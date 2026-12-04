import type { EntryRow } from '@/data/types'

export const MODULE = 'chain'
export const ENTITY = '流转'
export const NAME = '流转链条'
export const OPERATION_TERM = "流转确认"
export const FIELDS = ["流转编号", "样品编号", "交接人员", "交接时间", "回执编号", "封袋编号", "接收方保管位", "临时保管条件", "保管去向", "负责人", "附注"]
export const REQUIRED_FIELDS = ["流转编号", "样品编号", "交接人员"]
export const STATUS_ORDER = ["草稿", "待确认", "已提交", "待验保管", "挂起原经办", "继续流转", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"提交转交": "已提交", "继续转交": "继续流转", "流转确认": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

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
