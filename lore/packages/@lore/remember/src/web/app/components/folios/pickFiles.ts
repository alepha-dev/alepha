/**
 * Opens the browser's file picker and answers what was chosen, nothing when
 * it was dismissed. Must run inside the click that asked for it.
 */
export const pickFiles = (options: { accept?: string } = {}): Promise<File[]> =>
  new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    if (options.accept) input.accept = options.accept;
    input.addEventListener("change", () => resolve([...(input.files ?? [])]));
    input.addEventListener("cancel", () => resolve([]));
    input.click();
  });
