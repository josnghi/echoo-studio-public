import type { JobView } from '../../contracts/src/index';
import type {
  RecoveredProviderOutput,
  RecoveryStoredAsset,
  ResultRecoveryPort,
  ResultRecoveryTarget,
} from '../../contracts/src/result-recovery';

/** Delivery of an already completed result. This port has no generation or approval capability. */
export class ResultRecoveryApplication {
  public constructor(
    private readonly options: {
      repository: ResultRecoveryPort;
      download(target: ResultRecoveryTarget): Promise<RecoveredProviderOutput[]>;
      store(
        bytes: Uint8Array,
        mimeType: RecoveredProviderOutput['mimeType'],
      ): Promise<RecoveryStoredAsset>;
    },
  ) {}

  public async recover(jobId: string, correlationId: string): Promise<JobView> {
    const target = this.options.repository.resultRecoveryTarget(jobId);
    const downloaded = await this.options.download(target);
    const outputs = [];
    for (const output of downloaded) {
      const { bytes, ...identity } = output;
      outputs.push({ ...identity, asset: await this.options.store(bytes, output.mimeType) });
    }
    return this.options.repository.completeResultRecovery(target, outputs, correlationId);
  }
}
