import type { Db } from "@nmbm/db";
import type { FeedbackCreate, FeedbackStatusUpdate } from "@nmbm/shared";
import { notify } from "../../lib/notify.js";
import { notFound } from "../../plugins/errors.js";
import * as repository from "./repository.js";

export async function submitFeedback(db: Db, input: FeedbackCreate, submittedById: string) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const item = await repository.insert(tx, input, submittedById);
    await notify(tx, {
      kind: "feedback_submitted",
      entityId: item.id,
      actorId: submittedById,
      to: { holding: ["feedback.manage"] },
    });
    return item;
  });
}

export async function listAllFeedback(db: Db) {
  return repository.listAll(db);
}

export async function listMyFeedback(db: Db, submittedById: string) {
  return repository.listBySubmitter(db, submittedById);
}

export async function updateFeedbackStatus(
  db: Db,
  id: string,
  input: FeedbackStatusUpdate,
  resolvedById: string,
) {
  return db.transaction(async (raw) => {
    const tx = raw as unknown as Db;
    const before = await repository.find(tx, id);
    if (!before) throw notFound("Report not found");
    const item = await repository.updateStatus(tx, id, input.status, input.resolutionNote, resolvedById);
    if (item.status !== before.status) {
      await notify(tx, {
        kind: "feedback_updated",
        entityId: id,
        actorId: resolvedById,
        to: { userIds: [item.submittedById] },
      });
    }
    return item;
  });
}
