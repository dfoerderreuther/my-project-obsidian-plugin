import { promises as fs } from "fs";

export interface FolderSummary {
  text: string;
  fileCount: number;
  folderCount: number;
}

export async function readFolderSummary(folder: string): Promise<FolderSummary> {
  const entries = await fs.readdir(folder, { withFileTypes: true });
  const folders = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => `${entry.name}/`).sort((a, b) => a.localeCompare(b));
  const files = entries.filter((entry) => entry.isFile() && !entry.name.startsWith(".") && !entry.name.startsWith("~$"))
    .map((entry) => entry.name).sort((a, b) => a.localeCompare(b));
  const characters = Array.from([...folders, ...files].join(", "));
  const shortened = characters.length > 150;
  const preview = characters.slice(0, 150).join("").trimEnd();
  return {
    text: characters.length
      ? `${preview}${shortened ? `${preview.endsWith(",") ? " " : ""}...` : ""} (${files.length})`
      : "No files or subfolders (0)",
    fileCount: files.length,
    folderCount: folders.length,
  };
}
