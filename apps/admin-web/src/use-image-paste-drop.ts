import { useLayoutEffect, useRef, useState } from "react";

/** Image files carried by a paste or a drop (clipboard items first, then plain files). */
export const imageFilesOf = (data: DataTransfer | null): File[] => {
  if (data === null) return [];
  const fromItems = Array.from(data.items ?? [])
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
  if (fromItems.length > 0) return fromItems;
  return Array.from(data.files ?? []).filter((file) => file.type.startsWith("image/"));
};

/**
 * Ctrl+V pastes pictures anywhere on the page (text pastes are left alone) and files can be dropped on the page.
 * Returns whether a file is being dragged over the page, and the status text of the last paste.
 */
export function useImagePasteDrop(
  upload: (files: File[]) => void,
  onDropped?: () => void,
): { readonly fileDrag: boolean; readonly status: string } {
  const [fileDrag, setFileDrag] = useState(false);
  const [status, setStatus] = useState("");
  const uploadRef = useRef(upload);
  uploadRef.current = upload;
  const droppedRef = useRef(onDropped);
  droppedRef.current = onDropped;

  useLayoutEffect(() => {
    const onPaste = (event: ClipboardEvent): void => {
      const data = event.clipboardData;
      const files = imageFilesOf(data);
      if (files.length === 0) return;
      // Text on the clipboard (a copied cell, a copied web picture with its markup): the normal paste wins.
      const text = `${data?.getData("text/plain") ?? ""}${data?.getData("text/html") ?? ""}`;
      if (text.trim() !== "") return;
      event.preventDefault();
      setStatus(files.length === 1 ? "Imagem colada." : `${String(files.length)} imagens coladas.`);
      uploadRef.current(files);
    };
    const hasFiles = (event: DragEvent): boolean =>
      Array.from(event.dataTransfer?.types ?? []).includes("Files");
    let depth = 0;
    const onEnter = (event: DragEvent): void => {
      if (hasFiles(event)) depth += 1;
    };
    const onOver = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      setFileDrag(true);
    };
    const onLeave = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0 || event.relatedTarget === null) setFileDrag(false);
    };
    const onDrop = (event: DragEvent): void => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setFileDrag(false);
      droppedRef.current?.();
      uploadRef.current(Array.from(event.dataTransfer?.files ?? []));
    };
    document.addEventListener("paste", onPaste);
    document.addEventListener("dragenter", onEnter);
    document.addEventListener("dragover", onOver);
    document.addEventListener("dragleave", onLeave);
    document.addEventListener("drop", onDrop);
    return () => {
      document.removeEventListener("paste", onPaste);
      document.removeEventListener("dragenter", onEnter);
      document.removeEventListener("dragover", onOver);
      document.removeEventListener("dragleave", onLeave);
      document.removeEventListener("drop", onDrop);
    };
  }, []);

  return { fileDrag, status };
}
