// Type-checks only the given files, with the repo's own TypeScript and tsconfig: the program loads every file the
// tsconfig names (types come from all of them), but only the given files are checked. On a large project that is
// seconds where a whole `tsc --noEmit` is minutes.
// Usage (from checks.mjs, in its own process for the larger heap): tsc-changed.mjs <input.json> <output.json>
//   input:  { root, args: [tsc arguments from commands.typecheck], files: [repo-relative paths] }
//   output: { errors: [{ file, line, code, message }], not_in_program: [paths], ms }
//         | { fallback: "<why>" }  -> checks.mjs runs commands.typecheck itself instead
//         | { crash: "<why>" }     -> the typecheck could not run; the gate fails
import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve, relative } from 'node:path';

const [inPath, outPath] = process.argv.slice(2);
const done = (o) => { writeFileSync(outPath, JSON.stringify(o)); process.exit(0); };

// An exception (a TypeScript bug, a broken tsconfig plugin) is reported with its message, not as a stack tail.
try {
  const t0 = Date.now();
  const { root, args, files } = JSON.parse(readFileSync(inPath, 'utf8'));

  let ts;
  try { ts = createRequire(join(root, 'package.json'))('typescript'); } catch { done({ fallback: 'typescript is not installed in the repo' }); }

  // The command's own flags: -p/--project picks the tsconfig, the others override it as they would on the command line.
  const cl = ts.parseCommandLine(args);
  if (cl.errors.length) done({ fallback: `tsc arguments not understood (${ts.flattenDiagnosticMessageText(cl.errors[0].messageText, ' ')})` });
  if (cl.fileNames.length) done({ fallback: 'the typecheck command names files instead of a tsconfig' });
  const { project, ...overrides } = cl.options;
  let config = project ? resolve(root, project) : ts.findConfigFile(root, ts.sys.fileExists);
  if (config && existsSync(config) && statSync(config).isDirectory()) config = join(config, 'tsconfig.json');
  if (!config || !existsSync(config)) done({ fallback: 'no tsconfig.json found' });

  let fatal = null;
  const parsed = ts.getParsedCommandLineOfConfigFile(config, overrides, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { fatal = d; } });
  if (!parsed || fatal) done({ crash: `tsconfig could not be read: ${fatal ? ts.flattenDiagnosticMessageText(fatal.messageText, ' ') : config}` });
  // A solution-style tsconfig (project references) splits the files across programs; one program would miss them.
  if (parsed.projectReferences?.length) done({ fallback: 'the tsconfig uses project references' });

  const program = ts.createProgram({ rootNames: parsed.fileNames, options: parsed.options, projectReferences: parsed.projectReferences });
  const errors = [];
  const notInProgram = [];
  const rel = (p) => relative(root, p).replace(/\\/g, '/');
  // Report a file under the path it was asked for (git's), not the casing TypeScript found on disk: the gate looks the
  // path up in git's changed lines, and on Windows and macOS the two can differ only in case.
  const asked = new Map(files.map((f) => [rel(resolve(root, f)).toLowerCase(), f]));
  const pathOf = (fileName) => { const r = rel(fileName); return asked.get(r.toLowerCase()) ?? r; };
  const entry = (d, file) => ({ file, line: d.file.getLineAndCharacterOfPosition(d.start ?? 0).line + 1, code: `TS${d.code}`, message: ts.flattenDiagnosticMessageText(d.messageText, ' ').trim() });
  const isError = (d) => d.category === ts.DiagnosticCategory.Error;

  // Project-level problems, as tsc reports them first: the tsconfig (an extends that can't be read, an unknown or
  // conflicting option). One with a place (a line of tsconfig.json) goes through the changed-lines rule
  // like any error; one without a place means the check can't be trusted, so the typecheck could not run.
  const projectDiags = [...(parsed.errors ?? []), ...program.getOptionsDiagnostics()].filter(isError);
  const placeless = projectDiags.filter((d) => !d.file);
  if (placeless.length) done({ crash: `TypeScript reports a project problem: ${placeless.map((d) => `TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ')}` });
  for (const d of projectDiags) errors.push(entry(d, pathOf(d.file.fileName)));

  // tsc --noEmit also reports declaration diagnostics when declarations would be emitted (declaration, composite), for a
  // file with no other error (tsc adds them only when the rest is clean).
  const declarations = Boolean(parsed.options.declaration || parsed.options.composite);
  for (const f of files) {
    if (/\.json$/i.test(f)) continue; // a changed tsconfig: its errors come from the project check above
    const sf = program.getSourceFile(resolve(root, f));
    if (!sf) { notInProgram.push(f); continue; } // outside the tsconfig: a whole-project tsc would not check it either
    let diags = [...program.getSyntacticDiagnostics(sf), ...program.getSemanticDiagnostics(sf)].filter(isError);
    if (!diags.length && declarations && !sf.isDeclarationFile) diags = program.getDeclarationDiagnostics(sf).filter(isError);
    for (const d of diags) if (d.file) errors.push(entry(d, d.file === sf ? f : pathOf(d.file.fileName)));
  }
  done({ errors, not_in_program: notInProgram, ms: Date.now() - t0 });
} catch (err) {
  done({ crash: `TypeScript failed: ${err?.message ?? err}` });
}
