import { useCallback, useEffect, useRef, useState } from "react";

import { AdminApiError } from "./api.js";
import { crmErrorMessage, isAuthenticationRequired } from "./crm-shared.js";

export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const ACCEPTED = ["image/png", "image/jpeg", "image/webp"];

export interface UploadItem {
  readonly key: number;
  readonly name: string;
  readonly status: "uploading" | "failed";
  readonly message?: string;
}

/** pt-PT reason a file cannot be uploaded, or null when it can. */
export const fileProblem = (file: Blob & { name?: string }): string | null => {
  const name = file.name === undefined || file.name === "" ? "Imagem colada" : file.name;
  if (!ACCEPTED.includes(file.type)) return `${name}: tipo não suportado (use PNG, JPEG ou WEBP).`;
  if (file.size > IMAGE_MAX_BYTES) return `${name}: maior que 10 MB.`;
  return null;
};

/** What a list of pictures needs from the API: the quote and the catalog item provide one each. */
export interface ImageListApi<TImage extends ListedImage, TPatch> {
  /** Changes when the list belongs to something else (the quote or item id). */
  readonly key: string;
  readonly max: number;
  /** pt-PT sentence shown when the maximum is reached. */
  readonly limitMessage: string;
  list(): Promise<readonly TImage[]>;
  upload(file: Blob): Promise<TImage>;
  update(id: string, input: TPatch & { readonly expectedLockVersion: string }): Promise<TImage>;
  remove(id: string, expectedLockVersion?: string): Promise<void>;
  /** The list after a patch; the default puts the answer in place of the old picture. */
  merge?(list: readonly TImage[], updated: TImage, change: TPatch): readonly TImage[];
  /** True when the whole list is read again after the patch (a new cover moves the old one). */
  reloadAfter?(change: TPatch): boolean;
}

export interface ListedImage {
  readonly id: string;
  readonly lockVersion: string;
  readonly position: number;
}

const uploadMessage = (failure: unknown, name: string, limit: string): string => {
  if (failure instanceof AdminApiError) {
    if (failure.status === 415 || failure.reason === "INVALID_FILE")
      return `${name}: tipo não suportado (use PNG, JPEG ou WEBP).`;
    if (failure.status === 413) return `${name}: maior que 10 MB.`;
    if (failure.reason === "TOO_MANY_IMAGES") return limit;
  }
  return `${name}: ${crmErrorMessage(failure)}`;
};

/** Pictures of one owner (quote or catalog item): list, upload (with per-file progress), patch, delete and reorder. */
export function useImageList<TImage extends ListedImage, TPatch>(
  api: ImageListApi<TImage, TPatch>,
  onAuthenticationRequired: () => void,
) {
  const apiRef = useRef(api);
  apiRef.current = api;
  const [images, setImages] = useState<readonly TImage[]>([]);
  const [uploads, setUploads] = useState<readonly UploadItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<readonly TImage[]>([]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const counter = useRef(0);
  const inflight = useRef(0);

  const commit = useCallback((next: readonly TImage[]): void => {
    ref.current = next;
    setImages(next);
  }, []);

  const fail = useCallback(
    (failure: unknown, message?: string): void => {
      if (isAuthenticationRequired(failure)) onAuthenticationRequired();
      else setError(message ?? crmErrorMessage(failure));
    },
    [onAuthenticationRequired],
  );

  const reload = useCallback(async (): Promise<void> => {
    try {
      commit(await apiRef.current.list());
    } catch (failure) {
      fail(failure);
    }
  }, [api.key, commit, fail]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Every change waits for the previous one: lock versions are read when the request starts. */
  const serial = useCallback(<T>(work: () => Promise<T>): Promise<T> => {
    const job = queue.current.then(work, work);
    queue.current = job.catch(() => undefined);
    return job;
  }, []);

  const upload = useCallback(
    (files: readonly (Blob & { name?: string })[]): void => {
      setError(null);
      const problems: string[] = [];
      let room = apiRef.current.max - ref.current.length - inflight.current;
      for (const file of files) {
        const problem = fileProblem(file);
        const name = file.name === undefined || file.name === "" ? "Imagem colada" : file.name;
        if (problem !== null) {
          problems.push(problem);
          continue;
        }
        if (room <= 0) {
          problems.push(apiRef.current.limitMessage);
          break;
        }
        room -= 1;
        inflight.current += 1;
        counter.current += 1;
        const key = counter.current;
        setUploads((list) => [...list, { key, name, status: "uploading" }]);
        void serial(async () => {
          try {
            const created = await apiRef.current.upload(file);
            inflight.current -= 1;
            commit([...ref.current, created]);
            setUploads((list) => list.filter((item) => item.key !== key));
          } catch (failure) {
            inflight.current = Math.max(0, inflight.current - 1);
            const message = uploadMessage(failure, name, apiRef.current.limitMessage);
            setUploads((list) =>
              list.map((item) =>
                item.key === key ? { ...item, status: "failed", message } : item,
              ),
            );
            if (isAuthenticationRequired(failure)) onAuthenticationRequired();
          }
        });
      }
      if (problems.length > 0) setError(problems.join(" "));
    },
    [serial, commit, onAuthenticationRequired],
  );

  const dismissUpload = useCallback(
    (key: number): void => setUploads((list) => list.filter((item) => item.key !== key)),
    [],
  );

  const patch = useCallback(
    (id: string, change: TPatch): Promise<void> =>
      serial(async () => {
        const current = ref.current.find((image) => image.id === id);
        if (current === undefined) return;
        try {
          const updated = await apiRef.current.update(id, {
            ...change,
            expectedLockVersion: current.lockVersion,
          });
          const merge =
            apiRef.current.merge ??
            ((list: readonly TImage[], image: TImage) =>
              list.map((entry) => (entry.id === image.id ? image : entry)));
          commit(merge(ref.current, updated, change));
          if (apiRef.current.reloadAfter?.(change) === true) await reload();
        } catch (failure) {
          fail(failure);
          await reload();
        }
      }),
    [serial, commit, fail, reload],
  );

  const remove = useCallback(
    (id: string): Promise<void> =>
      serial(async () => {
        const current = ref.current.find((image) => image.id === id);
        try {
          await apiRef.current.remove(id, current?.lockVersion);
          commit(ref.current.filter((image) => image.id !== id));
        } catch (failure) {
          fail(failure);
          await reload();
        }
      }),
    [serial, commit, fail, reload],
  );

  /** Moves `id` to `toIndex` and saves the position of every picture whose place changed. */
  const move = useCallback(
    (id: string, toIndex: number): Promise<void> =>
      serial(async () => {
        const list = [...ref.current];
        const from = list.findIndex((image) => image.id === id);
        if (from < 0 || from === toIndex) return;
        const [item] = list.splice(from, 1);
        if (item === undefined) return;
        list.splice(Math.min(toIndex, list.length), 0, item);
        commit(list.map((image, position) => ({ ...image, position })));
        try {
          for (const [position, image] of list.entries()) {
            if (image.position === position) continue;
            const current = ref.current.find((entry) => entry.id === image.id);
            if (current === undefined) continue;
            const updated = await apiRef.current.update(image.id, {
              expectedLockVersion: current.lockVersion,
              position,
            } as unknown as TPatch & { readonly expectedLockVersion: string });
            commit(ref.current.map((entry) => (entry.id === image.id ? updated : entry)));
          }
        } catch (failure) {
          fail(failure);
          await reload();
        }
      }),
    [serial, commit, fail, reload],
  );

  return { images, uploads, error, setError, upload, dismissUpload, patch, remove, move, reload };
}
