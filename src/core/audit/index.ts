export * from './audit-generator.js';

// Backward/convenience aliases for SDK consumers
export {
  createAuditRecord as generateAuditRecord,
  createBatchAuditReport as generateBatchAuditReport,
} from './audit-generator.js';
