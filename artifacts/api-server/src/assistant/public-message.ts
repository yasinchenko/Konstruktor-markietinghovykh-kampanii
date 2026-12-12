/** Stored diagnostic text can predate the current product policy.
 * Preserve it in the ledger; never bring old billing notices back into the UI.
 */
export function publicAssistantMessage(message: string) {
  return /платн|стоимост|баланс|квот/iu.test(message)
    ? "Не удалось завершить подготовку. Сохранённые данные на месте; можно повторить запрос."
    : message;
}
