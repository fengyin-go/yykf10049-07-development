import type { EntryRow } from '@/data/types'

export const MODULE = 'photo'
export const ENTITY = '照片'
export const NAME = '现场拍照'
export const OPERATION_TERM = "照片确认"
export const FIELDS = ["照片编号", "拍摄时间", "拍摄对象", "拍摄方位", "封签编号", "签类型", "复封凭据", "合格判定", "负责人", "附注"]
export const REQUIRED_FIELDS = ["照片编号", "拍摄时间", "拍摄对象"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"照片确认": "已确认", "封签确认": "已确认", "判定合格": "待确认", "提交确认": "待确认", "撤回记录": "已撤回"}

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
