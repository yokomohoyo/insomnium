import { database as db } from '../common/database';
import type { BaseModel } from './index';

export const name = 'Unit Test Result';

export const type = 'UnitTestResult';

export const prefix = 'utr';

export const canDuplicate = false;

export const canSync = false;

export interface BaseUnitTestResult {
  results: Record<string, any>;
}

export type UnitTestResult = BaseModel & BaseUnitTestResult;

export const isUnitTestResult = (model: Pick<BaseModel, 'type'>): model is UnitTestResult => (
  model.type === type
);

export function init() {
  return {
    results: null,
  };
}

export function migrate(doc: UnitTestResult) {
  return doc;
}

// only the latest is shown
const KEPT = 5;

export async function create(patch: Partial<UnitTestResult> = {}) {
  if (!patch.parentId) {
    throw new Error('New UnitTestResult missing `parentId` ' + JSON.stringify(patch));
  }

  const result = await db.docCreate<UnitTestResult>(type, patch);
  const latest = await db.findMostRecentlyModified<UnitTestResult>(type, { parentId: patch.parentId }, KEPT);
  await db.removeWhere(type, { parentId: patch.parentId, _id: { $nin: [result._id, ...latest.map(({ _id }) => _id)] } });
  return result;
}

export function update(unitTest: UnitTestResult, patch: Partial<UnitTestResult>) {
  return db.docUpdate(unitTest, patch);
}

export function getByParentId(parentId: string) {
  return db.getWhere<UnitTestResult>(type, { parentId });
}

export function getLatestByParentId(parentId: string) {
  return db.getMostRecentlyModified<UnitTestResult>(type, { parentId });
}

export function getById(_id: string) {
  return db.getWhere<UnitTestResult>(type, {
    _id,
  });
}

export function all() {
  return db.all<UnitTestResult>(type);
}
