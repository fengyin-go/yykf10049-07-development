import type { EntryRow } from '@/data/types'

export const MODULE = 'reseal'
export const ENTITY = '复封凭据'
export const NAME = '复封凭据'
export const OPERATION_TERM = '结清凭据'
export const FIELDS = ["凭据编号", "原袋编号", "接替袋编号", "原袋状态", "原封签号", "新封签号", "旧照编号", "新照编号", "申请次数", "凭据状态", "负责人", "附注"]
export const REQUIRED_FIELDS = ["凭据编号", "原袋编号", "接替袋编号"]
export const STATUS_ORDER = ["复封中", "已结清", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"重投申请": "复封中", "结清凭据": "已结清", "撤回记录": "已撤回"}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
