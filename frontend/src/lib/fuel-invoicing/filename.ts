import type { ExtractedFields } from './types'

/**
 * Returns the base filename (without extension):
 *   "NSP Invoice - AP - <Manifest> - <yyyy-MM-dd HH-mm>"
 * In the new process there is no NSP bill:
 *   "Gen7 LP Invoice - AR - <Manifest> - <yyyy-MM-dd HH-mm>"
 */
export function buildFilename(
  fields: ExtractedFields | null,
  newProcess = false,
): string {
  const manifest = fields?.manifest ?? 'Unknown'
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const datePart = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const timePart = `${pad(now.getHours())}-${pad(now.getMinutes())}`
  const prefix = newProcess ? 'Gen7 LP Invoice - AR' : 'NSP Invoice - AP'
  return `${prefix} - ${manifest} - ${datePart} ${timePart}`
}
