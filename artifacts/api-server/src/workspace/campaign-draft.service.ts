import type { campaign } from "@workspace/db";
import { problem } from "../common/problem";
import { materialFields } from "./release.service";
import { assertFresh, briefBasis, canonical, flagsFor, planFindings, planSchema, requireNoErrors,
  writeMechanics, type Plan, type ProposalRow, type Tx } from "./plan-policy";

/** Stage a checked variant for preview, without approval, release or assignments.
 * The author's brief remains input; channels/audience/materials/mechanics are output.
 */
export async function stageCampaignVariant(tx: Tx, c: campaign, proposal: ProposalRow): Promise<campaign> {
  assertFresh(proposal, c);
  if (!proposal.reviewed || proposal.status === "rejected") problem(422, "REVIEW_REQUIRED", "Этот вариант ещё не готов. Выберите проверенный вариант.");
  const plan = planSchema.parse(proposal.plan);
  requireNoErrors(proposal.findings as Parameters<typeof requireNoErrors>[0]);
  requireNoErrors(planFindings(plan, briefBasis(c)));
  // Re-confirming the visible variant must not erase later manual improvements.
  if (c.selected_proposal_id === proposal.id && proposal.applied_revision !== null) return c;

  const audience = plan.audience ?? [{ key: "all", name: "Вся аудитория", criteria: plan.rationale }];
  const previous = c.selected_proposal_id ? await tx.campaign_proposal.findUnique({ where: { id: c.selected_proposal_id } }) : null;
  const prior = previous ? previous.plan as Plan : null;
  // Remove only provably unchanged AI-only segment definitions from the previous
  // variant. Participants, uploaded images and manual segment/material edits win.
  for (const old of prior?.audience ?? []) {
    if (old.key === "all" || audience.some(s => s.key === old.key)) continue;
    const row = await tx.segment.findFirst({ where: { campaign_id: c.id, key: old.key },
      include: { material: true, _count: { select: { participant: true } } } });
    if (!row || row._count.participant || row.name !== old.name || row.criteria !== old.criteria ||
      row.material.some(m => m.asset_id || !prior?.[m.channel as "email" | "sms"] ||
        canonical(materialFields(m)) !== canonical(prior[m.channel as "email" | "sms"]))) continue;
    await tx.material.deleteMany({ where: { campaign_id: c.id, segment_id: row.id } });
    await tx.segment.delete({ where: { id: row.id } });
  }
  for (const segment of audience) {
    await tx.segment.upsert({ where: { campaign_id_key: { campaign_id: c.id, key: segment.key } },
      create: { campaign_id: c.id, ...segment }, update: { name: segment.name, criteria: segment.criteria } });
  }
  await writeMechanics(tx, c.id, plan.mechanics);
  const segments = await tx.segment.findMany({ where: { campaign_id: c.id } });
  for (const segment of segments) for (const channel of plan.channels) {
    const fields = plan[channel]!;
    await tx.material.upsert({ where: { campaign_id_segment_id_channel: { campaign_id: c.id, segment_id: segment.id, channel } },
      create: { campaign_id: c.id, segment_id: segment.id, channel, ...fields }, update: fields });
  }
  const next = await tx.campaign.update({ where: { id: c.id }, data: {
    ...flagsFor(plan.mechanics, plan.channels), selected_proposal_id: proposal.id,
    title: c.title.trim() ? c.title : plan.concept.slice(0, 200),
  } });
  await tx.campaign_proposal.update({ where: { id: proposal.id }, data: {
    applied_revision: c.revision + 1, applied_snapshot: briefBasis(next),
  } });
  return next;
}
