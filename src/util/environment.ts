function quote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function shellValue(value: string): string {
  const first = value[0];
  if (first === "'" || first === '"') {
    if (value.length < 2 || value[value.length - 1] !== first) {
      throw new Error("Unclosed quote");
    }
    value = value.slice(1, -1);
    if (first === "'") return quote(value);
  }

  // Expand variable references in the login shell; keep all other input quoted.
  const references = /\\([$\\"])|\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g;
  const parts: string[] = [];
  let start = 0;
  let match: RegExpExecArray | null;
  while ((match = references.exec(value))) {
    parts.push(quote(value.slice(start, match.index)));
    parts.push(match[1] ? quote(match[1]) : `"\${${match[2] ?? match[3]}}"`);
    start = references.lastIndex;
  }
  parts.push(quote(value.slice(start)));
  return parts.join("");
}

export function environmentExports(input: string): string {
  const commands: string[] = [];
  for (const [index, line] of input.split(/\r?\n/).entries()) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match || match[2].includes("\0")) {
      throw new Error(`Invalid environment variable on line ${index + 1}. Use NAME=value.`);
    }
    const [, name, value] = match;
    try {
      commands.push(`export ${name}=${shellValue(value)}; `);
    } catch {
      throw new Error(`Invalid environment variable on line ${index + 1}. Close the surrounding quotes.`);
    }
  }
  return commands.join("");
}
