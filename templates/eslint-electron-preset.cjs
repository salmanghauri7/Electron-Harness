// EH Electron rules. Built-in ESLint rules only; every message names its R-id (see docs/CODING_RULES.md).
// Exports per-process rule maps. /eh:init wires them into .eslintrc overrides or flat-config blocks,
// merging option lists with any no-restricted-imports / no-restricted-syntax the repo already has.
const { builtinModules } = require('module');

const nodeBuiltins = builtinModules.filter((m) => !m.startsWith('_'));

const remoteImport = { name: '@electron/remote', message: 'R-007: the remote module is forbidden. Expose a narrow API from preload and call main over IPC.' };
const sendSync = {
  selector: "CallExpression[callee.property.name='sendSync']",
  message: 'R-006: ipcRenderer.sendSync blocks the renderer. Use ipcRenderer.invoke with a handler in main.',
};
// Code-quality rules shared by every process (R-030 to R-043). Selectors on TS nodes (TSAnyKeyword, ...) only match
// under a TypeScript parser and are harmless otherwise.
const common = [
  { selector: "CallExpression[callee.property.name='replace'][arguments.0.value=',']", message: "R-030: replace(',', ...) only changes the first comma, so 1,234 reads as 1.234. Use the shared number parser." },
  { selector: 'CatchClause > BlockStatement[body.length=0]', message: 'R-034: an empty catch swallows the error. Tell the user or log it.' },
  { selector: "CallExpression[callee.property.name='catch'] > :function[body.type='BlockStatement'][body.body.length=0]", message: 'R-034: .catch(() => {}) swallows the error. Tell the user or log it.' },
  { selector: "BinaryExpression[operator=/^[!=]==?$/][left.type='ChainExpression'][right.type='ChainExpression']", message: 'R-038: a?.x === b?.x is true when both are undefined. Check that one side exists first.' },
  { selector: 'JSXAttribute Literal[value=/^#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/]', message: 'R-042: no colour literals in JSX. Use a shared colour constant or an SCSS variable.' },
  { selector: 'JSXExpressionContainer > CallExpression[callee.type=/^(ArrowFunctionExpression|FunctionExpression)$/]', message: 'R-043: no IIFE in JSX. Compute the value before return, or use a small component.' },
  { selector: 'TSAnyKeyword', message: 'R-043: no any. Use a real type, or unknown and narrow it.' },
  { selector: 'TSNonNullExpression', message: 'R-043: no ! on a nullable value. Check for null instead.' },
];
const inlineStyle = { selector: "JSXAttribute[name.name='style']", message: 'R-041: no inline styles. Use SCSS with toRem(), SCSS variables and styles[`${COMPONENT_CLASS_PREFIX}__x`].' };

const webPref = (key, bad, id, fix) => ({
  selector: `Property[key.name='${key}'][value.value=${bad}]`,
  message: `${id}: ${key}: ${bad} is forbidden. ${fix}`,
});

module.exports = {
  renderer: {
    'no-restricted-imports': ['error', {
      // Built-ins as exact names: as patterns, "constants" or "events" would also match a repo's own folders.
      paths: [
        { name: 'electron', message: 'R-001: the renderer has no Electron or Node access. Use the API that preload exposes on window.' },
        remoteImport,
        ...nodeBuiltins.map((name) => ({ name, message: 'R-001: the renderer has no Node access. Move this work to main and reach it through preload.' })),
      ],
      patterns: [{ group: ['node:*'], message: 'R-001: the renderer has no Node access. Move this work to main and reach it through preload.' }],
    }],
    'no-restricted-syntax': ['error', sendSync, inlineStyle, ...common],
  },
  preload: {
    'no-restricted-imports': ['error', { paths: [remoteImport] }],
    'no-restricted-syntax': ['error', sendSync, ...common],
  },
  main: {
    'no-restricted-imports': ['error', { paths: [remoteImport] }],
    'no-restricted-syntax': ['error',
      webPref('nodeIntegration', true, 'R-002', 'Keep Node out of web content; use preload + contextBridge.'),
      webPref('contextIsolation', false, 'R-003', 'Context isolation must stay on.'),
      webPref('sandbox', false, 'R-004', 'Keep renderers sandboxed.'),
      webPref('webSecurity', false, 'R-005', 'Never disable web security; fix the origin or CSP instead.'),
      webPref('enableRemoteModule', true, 'R-007', 'The remote module is forbidden.'),
      ...common,
    ],
  },
};
