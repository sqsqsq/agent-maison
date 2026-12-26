import type { UnitCaseResult } from '../run-unit';
import { setRuntimeTestCase } from './runtime-test-control';

const discovered = Symbol('discovered');

export function discoveryResult(name: string): UnitCaseResult {
  return Object.assign({ name, ok: true }, { [discovered]: true });
}

export function isDiscoveryResult(row: UnitCaseResult): boolean {
  return (row as UnitCaseResult & { [discovered]?: boolean })[discovered] === true;
}

type CaseBoundary = (event: 'start' | 'end', name: string, result?: UnitCaseResult) => void;
let context: { discover: boolean; boundary: CaseBoundary } | undefined;

export function configureUnitCases(discover: boolean, boundary: CaseBoundary): void {
  context = { discover, boundary };
}

export function beginUnitCase(name: string): ((result?: UnitCaseResult) => void) | undefined {
  if (!context) return () => undefined;
  context.boundary('start', name);
  if (context.discover) {
    context.boundary('end', name);
    return;
  }
  const end = setRuntimeTestCase(name);
  return result => {
    end();
    context!.boundary('end', name, result);
  };
}

interface Case {
  name: string;
  run(): unknown;
}

function failure(name: string, error: unknown): UnitCaseResult {
  return { name, ok: false, error: error instanceof Error ? error.stack ?? error.message : String(error) };
}

export function runUnitCases(cases: readonly Case[]): UnitCaseResult[] {
  const results: UnitCaseResult[] = [];
  for (const test of cases) {
    const end = beginUnitCase(test.name);
    if (!end) continue;
    let result: UnitCaseResult;
    try {
      const returned = test.run() as { then?: unknown } | null | undefined;
      if (typeof returned?.then === 'function') {
        void Promise.resolve(returned).catch(() => undefined);
        throw new Error('a synchronous test returned a Promise; run it with runUnitCasesAsync()');
      }
      result = { name: test.name, ok: true };
    } catch (error) {
      result = failure(test.name, error);
    }
    results.push(result);
    end(result);
  }
  return results;
}

export async function runUnitCasesAsync(cases: readonly Case[]): Promise<UnitCaseResult[]> {
  const results: UnitCaseResult[] = [];
  for (const test of cases) {
    const end = beginUnitCase(test.name);
    if (!end) continue;
    let result: UnitCaseResult;
    try {
      await test.run();
      result = { name: test.name, ok: true };
    } catch (error) {
      result = failure(test.name, error);
    }
    results.push(result);
    end(result);
  }
  return results;
}
