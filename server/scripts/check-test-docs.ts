/**
 * Fails if a server test has no JSDoc comment directly above it (AGENTS.md: every test has a doc comment).
 * A test is a call to `it` or `test` imported from `node:test` (under any local name, including
 * `it.skip` / `.only` / `.todo` and a namespace import). "Directly above" means a `/** ... *\/` comment with
 * some text ends on the line before the call, or on the same line. It checks that the comment exists, not
 * what it says. Not seen: subtests made with a test context (`t.test(...)`) and tests registered through a
 * renamed copy (`const check = it`).
 * A `*.test.ts` file where no test call is recognised fails too, so a new style cannot slip past unchecked,
 * and so does a run that finds no test in any file.
 * GUT tests are checked by tools/test/check_doc_comments.sh.
 * Usage: node scripts/check-test-docs.ts [glob-or-file ...]  (default: test/**\/*.ts)
 */
import { globSync, readFileSync } from "node:fs";
import ts from "typescript";

const TEST_FUNCTIONS = new Set(["it", "test"]);
const MODIFIERS = new Set(["skip", "only", "todo"]);

/** The local names that `source` binds to node:test's test functions, and to the module as a whole. */
function testBindings(source: ts.SourceFile): { functions: Set<string>; modules: Set<string> } {
  const functions = new Set<string>();
  const modules = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (statement.moduleSpecifier.text !== "node:test") continue;
    const clause = statement.importClause;
    if (clause?.name) functions.add(clause.name.text);
    const named = clause?.namedBindings;
    if (!named) continue;
    if (ts.isNamespaceImport(named)) {
      modules.add(named.name.text);
      continue;
    }
    for (const element of named.elements) {
      const imported = (element.propertyName ?? element.name).text;
      if (TEST_FUNCTIONS.has(imported) || imported === "default") functions.add(element.name.text);
    }
  }
  return { functions, modules };
}

/** True when `call` registers a test: `it(...)`, `it.skip(...)`, `nodeTest.it(...)` and the like. */
function isTestCall(call: ts.CallExpression, bindings: ReturnType<typeof testBindings>): boolean {
  let callee: ts.Expression = call.expression;
  if (ts.isPropertyAccessExpression(callee) && MODIFIERS.has(callee.name.text)) callee = callee.expression;
  if (ts.isIdentifier(callee)) return bindings.functions.has(callee.text);
  return (
    ts.isPropertyAccessExpression(callee) &&
    ts.isIdentifier(callee.expression) &&
    bindings.modules.has(callee.expression.text) &&
    TEST_FUNCTIONS.has(callee.name.text)
  );
}

/** True when a non-empty JSDoc comment sits directly above `call` (or the `await` / `void` in front of it). */
function isDocumented(call: ts.CallExpression, source: ts.SourceFile): boolean {
  let node: ts.Node = call;
  while (
    ts.isAwaitExpression(node.parent) ||
    ts.isVoidExpression(node.parent) ||
    ts.isExpressionStatement(node.parent)
  ) {
    node = node.parent;
  }
  const text = source.text;
  const comment = ts.getLeadingCommentRanges(text, node.getFullStart())?.at(-1);
  if (!comment) return false;
  const body = text.slice(comment.pos, comment.end);
  if (!body.startsWith("/**") || body.slice(3, -2).replace(/[\s*]/g, "") === "") return false;
  const gap = text.slice(comment.end, node.getStart(source));
  return gap.trim() === "" && gap.split("\n").length <= 2;
}

const patterns = process.argv.length > 2 ? process.argv.slice(2) : ["test/**/*.ts"];
const files = patterns.flatMap((p) => globSync(p)).sort();
if (files.length === 0) {
  console.error(`FAIL: no files match ${patterns.join(" ")}.`);
  process.exit(1);
}

const missing: string[] = [];
const unseen: string[] = [];
let count = 0;
for (const file of files) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const bindings = testBindings(source);
  let inFile = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isTestCall(node, bindings)) {
      inFile += 1;
      if (!isDocumented(node, source)) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        const title = node.arguments[0]?.getText(source) ?? "";
        missing.push(`${file}:${String(line + 1)}: ${title}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  count += inFile;
  if (inFile === 0 && file.endsWith(".test.ts")) unseen.push(file);
}

if (missing.length > 0) {
  console.error("FAIL: these tests have no JSDoc comment directly above them:");
  for (const m of missing) console.error(`  ${m}`);
  process.exitCode = 1;
}
if (unseen.length > 0) {
  console.error("FAIL: no node:test `it` or `test` call found in these test files:");
  for (const f of unseen) console.error(`  ${f}`);
  process.exitCode = 1;
}
if (count === 0) {
  console.error(`FAIL: no tests found in ${patterns.join(" ")}.`);
  process.exitCode = 1;
}
if (process.exitCode === undefined) console.log(`ok: ${String(count)} server tests have a doc comment.`);
