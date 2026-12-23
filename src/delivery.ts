import type { Delivery, DeliveryType, Task } from './types'

export const deliveryLabels: Record<DeliveryType, string> = {
  TEXT: '纯文本',
  TEXT_FILE: 'TXT 文件',
  MARKDOWN_FILE: 'Markdown 文件',
}
export const textDelivery = (): Delivery => ({ deliveryType: 'TEXT', fileName: '' })

// 与后端的 Windows 单文件名规则保持一致，包括多重扩展名前的设备名。
const device = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³])$/i
export function fileError(type: DeliveryType, name: string): string {
  if (type === 'TEXT') return ''
  if (!name) return '请输入文件名'
  if (name.length > 120) return '文件名最多 120 个字符'
  if (name !== name.trim() || name.startsWith('.') || /[\\/:*?"<>|\p{Cc}\p{Cs}]/u.test(name)) {
    return '请只填文件名，不能包含路径、非法字符、首尾空格或以点开头'
  }
  if (device.test(name.split('.')[0].trimEnd())) return '不能使用 Windows 保留设备名'
  const suffix = type === 'TEXT_FILE' ? '.txt' : '.md'
  return name.toLowerCase().endsWith(suffix) ? '' : '文件名应以 ' + suffix + ' 结尾'
}

export function changeDelivery(current: Delivery, type: DeliveryType): Delivery {
  if (type === 'TEXT') return textDelivery()
  const suffix = type === 'TEXT_FILE' ? '.txt' : '.md'
  return { deliveryType: type, fileName: current.fileName.replace(/\.(?:txt|md)$/i, suffix) }
}

// 仅普通提交选择交付方式，向正在生成的任务追加要求仍然只传 input。
export function taskBody(input: string, delivery: Delivery) {
  return delivery.deliveryType === 'TEXT' ? { input } : { input, ...delivery }
}

export function isFile(task: Pick<Task, 'deliveryType'>) {
  return task.deliveryType === 'TEXT_FILE' || task.deliveryType === 'MARKDOWN_FILE'
}
