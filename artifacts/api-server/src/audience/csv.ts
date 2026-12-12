import { problem } from "../common/problem";

export const MAX_CSV_BYTES = 5_000_000;
export const MAX_PARTICIPANTS = 10_000;
export type CsvParticipant = { external_id: string; segment_key: string; line: number };
const control = /[\p{Cc}\p{Cf}]/u;
export function csvError(line: number, message: string): never {
  problem(422, "INVALID_CSV", `Строка ${line}: ${message}`, { line, field: "file" });
}

function decode(bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_CSV_BYTES) problem(413, "CSV_TOO_LARGE", "CSV должен быть не больше 5 000 000 байт.", { field: "file" });
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch {
    // Locate the physical line without retaining or exposing invalid file bytes.
    let start = 0, line = 1;
    for (let i = 0; i <= bytes.length; i++) {
      if (i === bytes.length || bytes[i] === 10 || bytes[i] === 13) {
        try { new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start, i)); }
        catch { csvError(line, "файл должен быть в кодировке UTF-8."); }
        if (bytes[i] === 13 && bytes[i + 1] === 10) i++;
        start = i + 1; line++;
      }
    }
    csvError(1, "файл должен быть в кодировке UTF-8.");
  }
}

/** Strict, bounded RFC4180-style parser: comma, quotes, LF/CRLF, optional BOM. */
export function parseAudienceCsv(bytes: Uint8Array): CsvParticipant[] {
  const text = decode(bytes);
  const records: { cells: string[]; line: number }[] = [];
  let cells: string[] = [], value = "", state: "field" | "quoted" | "closed" = "field";
  let line = 1, recordLine = 1, active = false;
  function field() {
    cells.push(value); value = ""; state = "field";
    if (cells.length > 2) csvError(recordLine, "ожидаются только external_id и необязательный segment_key.");
  }
  function record() {
    field(); records.push({ cells, line: recordLine }); cells = []; active = false;
    if (records.length > MAX_PARTICIPANTS + 1) csvError(recordLine, "в файле больше 10 000 участников.");
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    active = true;
    if (state === "quoted") {
      if (ch === '"') {
        if (text[i + 1] === '"') { value += '"'; i++; } else state = "closed";
      } else if (ch === "\r" || ch === "\n") {
        value += ch;
        if (ch === "\r" && text[i + 1] === "\n") { value += "\n"; i++; }
        line++;
      } else value += ch;
    } else if (ch === ",") {
      field();
    } else if (ch === "\r" || ch === "\n") {
      record();
      if (ch === "\r" && text[i + 1] === "\n") i++;
      line++; recordLine = line;
    } else if (ch === '"') {
      if (state === "closed" || value !== "") csvError(line, "некорректная кавычка в CSV.");
      state = "quoted";
    } else {
      if (state === "closed") csvError(line, "после закрывающей кавычки допустим только разделитель или конец строки.");
      value += ch;
    }
  }
  if (state === "quoted") csvError(recordLine, "не закрыта кавычка.");
  if (active || cells.length || value) record();
  if (!records.length) csvError(1, "файл пуст; нужен заголовок external_id.");
  const headers = records.shift()!.cells;
  if (!headers.includes("external_id") || new Set(headers).size !== headers.length ||
      headers.some(h => h !== "external_id" && h !== "segment_key")) {
    csvError(1, "заголовки: external_id и необязательный segment_key, без повторов и пробелов.");
  }
  if (!records.length) csvError(2, "нет участников для импорта.");
  const seen = new Set<string>();
  return records.map(row => {
    if (row.cells.length !== headers.length) csvError(row.line, "число столбцов не совпадает с заголовком.");
    const id = row.cells[headers.indexOf("external_id")];
    const key = headers.includes("segment_key") ? row.cells[headers.indexOf("segment_key")] || "all" : "all";
    if (!id || Array.from(id).length > 128) csvError(row.line, "ID должен содержать от 1 до 128 символов.");
    if (id !== id.trim()) csvError(row.line, "внешние пробелы в ID запрещены; значение не изменено.");
    if (control.test(id)) csvError(row.line, "управляющие и невидимые форматирующие символы в ID запрещены.");
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(key)) csvError(row.line, "некорректный ключ сегмента.");
    if (seen.has(id)) csvError(row.line, "ID повторяется внутри файла.");
    seen.add(id);
    return { external_id: id, segment_key: key, line: row.line };
  });
}
