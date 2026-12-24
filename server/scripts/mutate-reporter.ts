/**
 * A `node --test` reporter for the mutation runner (issue #408): at the first test that fails it writes a marker file
 * (`MUTATION_FAIL_MARKER`) naming the test, so the runner can stop the run there. It reads the runner's structured
 * events, never the printed output, so a test's name or what it prints cannot pass for a failure.
 *
 * A failure is what would make `node --test` exit non-zero: a finished test or suite that did not pass and is neither
 * `todo` nor `skip` (a test inside a todo suite is reported as todo). It prints nothing.
 */
import { renameSync, writeFileSync } from "node:fs";
import type { TestEvent } from "node:test/reporters";

export default async function* stopAtFirstFailure(source: AsyncIterable<TestEvent>): AsyncGenerator<string> {
  const marker = process.env["MUTATION_FAIL_MARKER"] ?? "";
  // The names of the running test and its suites, outermost first; `test:dequeue` arrives in execution order.
  const path: string[] = [];
  let written = false;
  for await (const event of source) {
    if (event.type === "test:dequeue") {
      path.length = event.data.nesting;
      path.push(event.data.name);
      continue;
    }
    if (event.type !== "test:complete" || written || marker === "") continue;
    const { details, todo, skip, nesting, name } = event.data;
    if (details.passed || (todo !== undefined && todo !== false) || (skip !== undefined && skip !== false)) continue;
    written = true;
    writeFileSync(`${marker}.part`, JSON.stringify({ names: [...path.slice(0, nesting), name] }));
    renameSync(`${marker}.part`, marker);
  }
  // A reporter must be a generator; this one has nothing to say.
  yield "";
}
