/**
 * WS-SUP module surface. Deliberately not re-exported from `packages/adapters/src/index.ts`: no app
 * may use a supplier CLI until integration is approved by the Product Owner.
 */
export { agyDialect, AGY_SUPPLIER_ID, AGY_STREAM_SCHEMA_STATUS } from './agy';
export type {
  SupplierCliDialect,
  SupplierCliStreamParser,
  SupplierCliParsedOutcome,
} from './dialect';
export { createSupplierCli, type SupplierCliConfig, type SupplierCliFiles } from './runner';
