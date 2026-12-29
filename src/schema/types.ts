// Mirrors analyzer/src/ApiAnalyzer.Core/ApiSchema.cs. The analyzer leaves out fields that are null.

export const SUPPORTED_VERSION = 2;

export interface ApiSchema {
  schemaVersion: number;
  project: string;
  pipeline: PipelineStep[];
  endpoints: ApiEndpoint[];
  methods: Record<string, ApiMethod>;
  diagnostics: string[];
}

export interface PipelineStep {
  kind: 'middleware' | 'exceptionHandler';
  type: string;
  methods: string[];
  conditional: boolean;
  exceptions: ApiException[];
}

export interface ApiEndpoint {
  httpMethod: string;
  route: string;
  routing: 'attribute' | 'conventional';
  action: string;
  filters: ApiFilter[];
  exceptions: ApiException[];
}

export interface ApiFilter {
  type: string;
  scope: 'global' | 'controller' | 'action';
  methods: string[];
}

export interface ApiException {
  type: string;
  thrownIn: string;
  line: number;
  escapes: boolean;
  unhandled: boolean;
  handledBy: ExceptionCatcher[];
}

export interface ExceptionCatcher {
  kind: 'catch' | 'exceptionFilter' | 'middleware' | 'exceptionHandler' | 'useExceptionHandler';
  method?: string;
  line?: number;
  certain: boolean;
  rethrows: boolean;
}

export interface ApiMethod {
  namespace: string;
  type: string;
  name: string;
  signature: string;
  file: string;
  line: number;
  calls: ApiCall[];
  returns: ApiReturn[];
}

/** A place where a method returns control. end: it ran to the end without a return. */
export interface ApiReturn {
  kind: 'return' | 'yield' | 'end';
  line: number;
  expression?: string;
}

export type CallKind = 'direct' | 'di' | 'interface' | 'virtual' | 'constructor' | 'property' | 'reference';

export interface ApiCall {
  line: number;
  kind: CallKind;
  declared: string;
  targets: CallTarget[];
}

export interface CallTarget {
  method: string;
  implementation?: string;
  lifetime?: string;
  resolvedBy: 'code' | 'registration' | 'sourceScan';
  isDefault: boolean;
}
