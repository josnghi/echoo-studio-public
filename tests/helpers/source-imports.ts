import { posix } from 'node:path';
import ts from 'typescript';

export type SourceModuleReference = {
  module: string;
  syntax: 'dynamic-import' | 'export-from' | 'import-equals' | 'require' | 'static-import';
};

export type ForbiddenImportViolation = SourceModuleReference & {
  reason: string;
};

function literalModule(node: ts.Node | undefined): string | undefined {
  return node && ts.isStringLiteralLike(node) ? node.text : undefined;
}

export function extractSourceModuleReferences(source: string): SourceModuleReference[] {
  const sourceFile = ts.createSourceFile(
    'boundary-probe.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const references: SourceModuleReference[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const module = literalModule(node.moduleSpecifier);
      if (module) references.push({ module, syntax: 'static-import' });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      const module = literalModule(node.moduleReference.expression);
      if (module) references.push({ module, syntax: 'import-equals' });
    } else if (ts.isExportDeclaration(node)) {
      const module = literalModule(node.moduleSpecifier);
      if (module) references.push({ module, syntax: 'export-from' });
    } else if (ts.isCallExpression(node) && node.arguments.length === 1) {
      const module = literalModule(node.arguments[0]);
      if (module && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        references.push({ module, syntax: 'dynamic-import' });
      } else if (module && ts.isIdentifier(node.expression) && node.expression.text === 'require') {
        references.push({ module, syntax: 'require' });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return references;
}

export function forbiddenRuntimeImportReason(module: string): string | undefined {
  if (
    /^(?:node:)?(?:http|https|http2|net|tls|dgram|child_process)$/u.test(module) ||
    module === 'cross-spawn'
  ) {
    return 'network or child-process runtime module is forbidden';
  }
  if (/^(?:axios|got|node-fetch|undici)(?:\/|$)/u.test(module)) {
    return 'HTTP client module is forbidden';
  }
  // The scoped alternatives are matched by a trailing `/` rather than by `(?:\/|$)`. Written the
  // other way — as `^@playwright\/(?:\/|$)` — the group can never match, because the character
  // after `@playwright/` is the first letter of the subpackage. That is how `@playwright/test`,
  // `@anthropic-ai/sdk`, and `@google/generative-ai` were all slipping past this detector while
  // appearing to be covered. ESLint's own `@google/**` and `@anthropic-ai/**` patterns did catch
  // them, so nothing was actually reachable; this scan simply was not the thing catching it.
  if (
    /(?:^|\/)(?:playwright|playwright-core|puppeteer|puppeteer-core)(?:\/|$)|^(?:@playwright|@puppeteer)\/|^(?:selenium-webdriver|webdriverio)(?:\/|$)/u.test(
      module,
    )
  ) {
    return 'browser automation module is forbidden';
  }
  if (
    /^(?:openai|googleapis|groq-sdk)(?:\/|$)|^(?:@google|@google-cloud|@anthropic-ai|@mistralai)\//u.test(
      module,
    )
  ) {
    return 'live provider SDK is forbidden';
  }
  if (
    /^@modelcontextprotocol\/sdk\/(?:server|client)\/(?:sse|streamableHttp|websocket)(?:\.|\/|$)/iu.test(
      module,
    )
  ) {
    return 'remote MCP transport is forbidden';
  }
  return undefined;
}

/**
 * Repository roots that own runtime infrastructure. A client-only process may not import from any
 * of them, whatever the imported symbol happens to be called.
 */
export const clientOnlyForbiddenRoots = [
  'apps/control-plane',
  'apps/worker',
  'packages/persistence',
  'packages/adapters',
  'packages/asset-store',
] as const;

/**
 * Resolves a module specifier to a repository-relative path. Relative specifiers are resolved
 * against the importing file so that `'../../control-plane/src/runtime'` is recognized as
 * `apps/control-plane/src/runtime`. Non-relative specifiers are returned normalized and matched by
 * path segment instead.
 */
export function resolveModuleReference(relativeFile: string, module: string): string {
  const normalizedFile = relativeFile.replaceAll('\\', '/');
  const normalizedModule = module.replaceAll('\\', '/');
  if (!normalizedModule.startsWith('.')) return normalizedModule;
  return posix.normalize(posix.join(posix.dirname(normalizedFile), normalizedModule));
}

/** PO's M07 SCENE/ENGINE-A exception: named pure helpers in one web module only. */
export function isSceneTimeHelperImport(
  relativeFile: string,
  source: string,
  module: string,
): boolean {
  if (
    relativeFile !== 'apps/studio-web/src/scene-model.ts' ||
    !/^packages\/domain\/src\/editor(?:\.[jt]s)?$/u.test(
      resolveModuleReference(relativeFile, module),
    )
  )
    return false;
  const file = ts.createSourceFile(
    'scene-model.ts',
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const references = extractSourceModuleReferences(source).filter((ref) => ref.module === module);
  const declarations = file.statements.filter(
    (node): node is ts.ImportDeclaration =>
      ts.isImportDeclaration(node) && literalModule(node.moduleSpecifier) === module,
  );
  return (
    declarations.length > 0 &&
    references.length === declarations.length &&
    declarations.every((node) => {
      const clause = node.importClause,
        bindings = clause?.namedBindings;
      return (
        !clause?.name &&
        bindings &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((e) =>
          [
            'editorTime',
            'convertEditorTicks',
            'timelineExtent',
            'nextTrackOrder',
            'editorFrame',
            'editorDuration',
            'compositionItems',
          ].includes((e.propertyName ?? e.name).text),
        )
      );
    })
  );
}

/**
 * Enforces the client-only boundary by resolved path rather than by symbol name.
 *
 * The earlier detector matched the module specifier against `/createRuntime|persistence|worker/`.
 * `createRuntime` is a named export, so the specifier of a real violation
 * (`'../../control-plane/src/runtime'`) contained none of those words and the check could not fire.
 */
export function findClientOnlyBoundaryViolations(
  relativeFile: string,
  source: string,
): ForbiddenImportViolation[] {
  return extractSourceModuleReferences(source).flatMap((reference) => {
    const resolved = resolveModuleReference(relativeFile, reference.module);
    const root = clientOnlyForbiddenRoots.find(
      (candidate) =>
        resolved === candidate ||
        resolved.startsWith(`${candidate}/`) ||
        resolved.includes(`/${candidate}/`),
    );
    return root
      ? [{ ...reference, reason: `client-only boundary violated: resolves into ${root}` }]
      : [];
  });
}

export function findForbiddenImportViolations(source: string): ForbiddenImportViolation[] {
  return extractSourceModuleReferences(source).flatMap((reference) => {
    const reason = forbiddenRuntimeImportReason(reference.module);
    return reason ? [{ ...reference, reason }] : [];
  });
}
