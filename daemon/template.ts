import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { home, templateDir } from "./paths.ts";

export function templateFiles(): string[] {
  return readdirSync(templateDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(templateDir, join(entry.parentPath, entry.name)))
    .sort();
}

export function templateText(file: string): Buffer {
  return readFileSync(join(templateDir, file));
}

export function copyToHome(file: string): void {
  const target = join(home, file);
  mkdirSync(dirname(target), { recursive: true });
  rmSync(target, { force: true });
  writeFileSync(target, templateText(file));
}

export function copyMissingToHome(): void {
  for (const file of templateFiles()) {
    if (!existsSync(join(home, file))) copyToHome(file);
  }
}
