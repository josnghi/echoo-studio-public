import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { promptEngineAssist } from '../../../../packages/application/src/prompt-engine-service';
import type {
  PromptRepairEvidence,
  PromptAssistSettings,
} from '../../../../packages/contracts/src/studio-prompt-assist';
import type { PromptPackageV1 } from '../../../../packages/contracts/src/prompt-package';
import { OutboundPolicyError } from '../../../../packages/adapters/src/supplier-cli/outbound-manifest';
import type { ProductionRunService } from '../production-run-service';
import { productionBriefSupplier } from './planning';

/** M09C repair with production outbound admission. Only the prompt and repair evidence leave Studio. */
export async function draftProductionRepair(
  production: Pick<ProductionRunService, 'dispatchOutbound'>,
  runtimeRoot: string,
  settings: PromptAssistSettings,
  supplier: typeof productionBriefSupplier,
  runId: string,
  revision: number,
  parent: PromptPackageV1,
  savedPrompt: string,
  evidence: PromptRepairEvidence,
) {
  const directory = path.join(runtimeRoot, 'production-repair-' + randomUUID());
  const readiness = supplier(settings, runtimeRoot);
  return promptEngineAssist(
    parent,
    [
      {
        supplierId: readiness.supplierId,
        check: () => readiness.check(),
        resetAuthState: () => readiness.resetAuthState(),
        run: (request, options) => {
          if (
            request.context?.files?.length ||
            request.context?.documents?.length ||
            request.context?.text
          )
            throw new OutboundPolicyError();
          const counts = { prompts: 1, qc_findings: Math.max(1, evidence.findings.length) };
          return production.dispatchOutbound(
            runId,
            revision,
            {
              runtimeRoot,
              contextDirectory: directory,
              skillsRoot: runtimeRoot,
              skills: [],
              ledgers: [],
              references: [],
              manifest: { step: 'repair', categories: ['prompts', 'qc_findings'], counts },
            },
            async () => {
              await mkdir(directory);
              return {
                context: request,
                bytes: Buffer.byteLength(request.prompt),
                counts,
                references: [],
                close: () => rm(directory, { recursive: true, force: true }),
              };
            },
            (staged) => supplier(settings, directory).run(staged, options),
          );
        },
      },
    ],
    {
      enabled: true,
      mode: 'live',
      preferredSupplier: 'agy',
      currentPrompt: savedPrompt,
      repair: evidence,
      acceptFinalJsonLine: true,
    },
  );
}
