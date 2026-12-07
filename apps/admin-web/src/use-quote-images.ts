import { useCallback, useEffect, useRef, useState } from "react";

import {
  AdminApiError,
  deleteAdminQuoteImage,
  listAdminQuoteImages,
  updateAdminQuoteImage,
  uploadAdminQuoteImage,
} from "./api.js";
import { crmErrorMessage, isAuthenticationRequired } from "./crm-shared.js";

export type QuoteImage = Awaited<ReturnType<typeof listAdminQuoteImages>>[number];
export type ImagePatch = Parameters<typeof updateAdminQuoteImage>[2] extends infer P
  ? Omit<P, "expectedLockVersion">
  : never;

export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const IMAGE_MAX_COUNT = 60;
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

const uploadMessage = (failure: unknown, name: string): string => {
  if (failure instanceof AdminApiError) {
    if (failure.status === 415 || failure.reason === "INVALID_FILE")
      return `${name}: tipo não suportado (use PNG, JPEG ou WEBP).`;
    if (failure.status === 413) return `${name}: maior que 10 MB.`;
    if (failure.reason === "TOO_MANY_IMAGES")
      return `Limite de ${IMAGE_MAX_COUNT} imagens por orçamento atingido.`;
  }
  return `${name}: ${crmErrorMessage(failure)}`;
};

/** Pictures of one quote: list, upload (with per-file progress), patch, delete and reorder. */
export function useQuoteImages(quoteId: string, onAuthenticationRequired: () => void) {
  const [images, setImages] = useState<readonly QuoteImage[]>([]);
  const [uploads, setUploads] = useState<readonly UploadItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<readonly QuoteImage[]>([]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const counter = useRef(0);
  const inflight = useRef(0);

  const commit = useCallback((next: readonly QuoteImage[]): void => {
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
      commit(await listAdminQuoteImages(quoteId));
    } catch (failure) {
      fail(failure);
    }
  }, [quoteId, commit, fail]);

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
      let room = IMAGE_MAX_COUNT - ref.current.length - inflight.current;
      for (const file of files) {
        const problem = fileProblem(file);
        const name = file.name === undefined || file.name === "" ? "Imagem colada" : file.name;
        if (problem !== null) {
          problems.push(problem);
          continue;
        }
        if (room <= 0) {
          problems.push(`Limite de ${IMAGE_MAX_COUNT} imagens por orçamento atingido.`);
          break;
        }
        room -= 1;
        inflight.current += 1;
        counter.current += 1;
        const key = counter.current;
        setUploads((list) => [...list, { key, name, status: "uploading" }]);
        void serial(async () => {
          try {
            const created = await uploadAdminQuoteImage(quoteId, file);
            inflight.current -= 1;
            commit([...ref.current, created]);
            setUploads((list) => list.filter((item) => item.key !== key));
          } catch (failure) {
            inflight.current = Math.max(0, inflight.current - 1);
            const message = uploadMessage(failure, name);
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
    [quoteId, serial, commit, onAuthenticationRequired],
  );

  const dismissUpload = useCallback(
    (key: number): void => setUploads((list) => list.filter((item) => item.key !== key)),
    [],
  );

  const patch = useCallback(
    (id: string, change: ImagePatch): Promise<void> =>
      serial(async () => {
        const current = ref.current.find((image) => image.id === id);
        if (current === undefined) return;
        try {
          const updated = await updateAdminQuoteImage(quoteId, id, {
            ...change,
            expectedLockVersion: current.lockVersion,
          });
          // A new cover takes the cover from the previous one (their lock versions moved).
          const covered = change.isCover === true;
          commit(
            ref.current.map((image) =>
              image.id === id
                ? updated
                : covered && image.isCover
                  ? { ...image, isCover: false }
                  : image,
            ),
          );
          if (covered) await reload();
        } catch (failure) {
          fail(failure);
          await reload();
        }
      }),
    [quoteId, serial, commit, fail, reload],
  );

  const remove = useCallback(
    (id: string): Promise<void> =>
      serial(async () => {
        const current = ref.current.find((image) => image.id === id);
        try {
          await deleteAdminQuoteImage(quoteId, id, current?.lockVersion);
          commit(ref.current.filter((image) => image.id !== id));
        } catch (failure) {
          fail(failure);
          await reload();
        }
      }),
    [quoteId, serial, commit, fail, reload],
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
            const updated = await updateAdminQuoteImage(quoteId, image.id, {
              expectedLockVersion: current.lockVersion,
              position,
            });
            commit(ref.current.map((entry) => (entry.id === image.id ? updated : entry)));
          }
        } catch (failure) {
          fail(failure);
          await reload();
        }
      }),
    [quoteId, serial, commit, fail, reload],
  );

  return { images, uploads, error, setError, upload, dismissUpload, patch, remove, move, reload };
}
