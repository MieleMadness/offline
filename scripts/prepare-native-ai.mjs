// Materialize only immutable Git blobs from the reviewed Open Photo commit.
// Use the checkout or a full local recovery mirror. No network or working files.
import {execFileSync} from "node:child_process";
import {existsSync, mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {dirname, join, resolve} from "node:path";
import {fileURLToPath} from "node:url";
import assert from "node:assert/strict";

const revision = "6901249abcb79b2908fafc3fff0e621aba09302e";
const trees = {
  "miele-photo-ai-core": "b3ff452cc470a2ab2062eed9738ca1951f7a5631",
  "miele-photo-ai-native": "5a92884e66442d6d1a03f8faf4862bb109dbf3a9",
};
const source = process.argv[2];
assert.ok(source, "Pass the path to the local Open Photo Git checkout or mirror");
const root = fileURLToPath(new URL("../crates/.open-photo/0.1.12/", import.meta.url));
const git = (...args) => execFileSync("git", ["--no-lazy-fetch", "-C", resolve(source), ...args]);
for (const [name, tree] of Object.entries(trees)) {
  assert.equal(git("rev-parse", revision + ":crates/" + name).toString().trim(), tree);
  for (const line of git("ls-tree", "-r", tree).toString().trim().split("\n")) {
    const [,blob,path] = /^100644 blob ([0-9a-f]{40})\t([a-zA-Z0-9_.\/-]+)$/.exec(line);
    const file = join(root, name, path);
    const bytes = git("cat-file", "blob", blob);
    if (!existsSync(file)) {
      mkdirSync(dirname(file), {recursive: true});
      writeFileSync(file, bytes, {flag: "wx"});
    }
    assert.ok(readFileSync(file).equals(bytes), "Changed pinned file: " + file);
  }
  console.log(name, tree);
}
