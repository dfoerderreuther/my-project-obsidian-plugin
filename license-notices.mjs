import * as fs from "node:fs";
import * as path from "node:path";

export const licenseNotices = {
  name: "license-notices",
  setup(build) {
    build.onEnd((result) => {
      if (result.errors.length) return;
      const packages = new Set();
      for (const output of Object.values(result.metafile.outputs)) {
        for (const [input, info] of Object.entries(output.inputs)) {
          if (!info.bytesInOutput) continue;
          const index = input.lastIndexOf("node_modules/");
          if (index < 0) continue;
          const parts = input.slice(index + 13).split("/");
          packages.add(input.slice(0, index + 13) + parts.slice(0, parts[0].startsWith("@") ? 2 : 1).join("/"));
        }
      }
      const notices = new Map();
      for (const root of [...packages].sort()) {
        const metadata = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
        const files = fs.readdirSync(root).filter((name) => /^(licen[cs]e|notice)([.\-]|$)/i.test(name)).sort();
        const text = files.length
          ? files.map((name) => fs.readFileSync(path.join(root, name), "utf8")).join("\n\n")
          : `License: ${metadata.license}\nSource: ${typeof metadata.repository === "string" ? metadata.repository : metadata.repository?.url ?? metadata.homepage}`;
        const names = notices.get(text) ?? [];
        names.push(`${metadata.name}@${metadata.version}`);
        notices.set(text, names);
      }
      const text = [...notices].map(([license, names]) => `${names.join("\n")}\n\n${license}`).join("\n\n----\n\n");
      fs.appendFileSync(build.initialOptions.outfile, `\n/*!\nThird-party notices\n\n${text.replace(/\*\//g, "* /")}\n*/\n`);
    });
  },
};
