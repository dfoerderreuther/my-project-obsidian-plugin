import type { Project } from "../model/project";
import { useEffect, useState } from "react";
import { readFolderSummary, type FolderSummary } from "../services/folderSummary";

export function CopilotWelcome({ project }: { project: Project | null }) {
  const [summaries, setSummaries] = useState<Record<string, FolderSummary | null>>({});
  useEffect(() => {
    let active = true;
    setSummaries({});
    const folders = project ? new Set([project.absDir, ...project.writes, ...project.reads]) : [];
    for (const folder of folders) {
      void readFolderSummary(folder)
        .then((summary) => { if (active) setSummaries((current) => ({ ...current, [folder]: summary })); })
        .catch(() => { if (active) setSummaries((current) => ({ ...current, [folder]: null })); });
    }
    return () => { active = false; };
  }, [project]);

  function files(folder: string) {
    const summary = summaries[folder];
    const title = summary
      ? `${summary.fileCount} ${summary.fileCount === 1 ? "file" : "files"}, ${summary.folderCount} ${summary.folderCount === 1 ? "subfolder" : "subfolders"}. Subfolder contents are not counted.`
      : undefined;
    return <td title={title}>{summary === undefined ? "Loading..." : summary === null ? "Cannot read folder" : summary.text}</td>;
  }

  if (!project) return <div className="mpp-chat-welcome">Choose a project from My Project Panel.</div>;
  return <div className="mpp-chat-welcome">
    <p>You're working on <strong>{project.frontmatter.title ?? "Project"}</strong>. GitHub Copilot uses this project's Obsidian Notes folder for new notes
      {project.writes.length ? " and the first Write folder for new documents." : "."}
      {!project.writes.length && " No Write folder is configured for new documents."}
      {project.reads.length > 0 && " Read folders provide reference material."}
    </p>
    <table className="mpp-chat-context" aria-label="Project context locations">
      <thead><tr><th scope="col">Context</th><th scope="col">Location</th><th scope="col">Files</th></tr></thead>
      <tbody>
        <tr><th scope="row">Notes</th><td><code>{project.absDir}</code></td>{files(project.absDir)}</tr>
        {project.writes.map((folder, index) => <tr key={`write-${index}`}>
          <th scope="row">Write</th><td><code>{folder}</code>{index === 0 && <strong className="mpp-chat-document-target"> (new documents)</strong>}</td>{files(folder)}
        </tr>)}
        {!project.writes.length && <tr><th scope="row">Write</th><td>Not configured</td><td>-</td></tr>}
        {project.reads.map((folder, index) => <tr key={`read-${index}`}>
          <th scope="row">Read</th><td><code>{folder}</code></td>{files(folder)}
        </tr>)}
        {!project.reads.length && <tr><th scope="row">Read</th><td>Not configured</td><td>-</td></tr>}
      </tbody>
    </table>
  </div>;
}
