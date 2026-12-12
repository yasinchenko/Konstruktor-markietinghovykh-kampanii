import { describe, expect, it } from "vitest";
import { parseAudienceCsv, MAX_CSV_BYTES } from "../../artifacts/api-server/src/audience/csv";

const bytes = (s: string) => Buffer.from(s, "utf8");
function failure(input: Uint8Array) {
  try { parseAudienceCsv(input); throw new Error("Expected CSV error"); }
  catch (e) {
    const error = e as { getResponse?: () => unknown; getStatus?: () => number };
    if (!error.getResponse) throw e;
    return { status: error.getStatus!(), body: error.getResponse() };
  }
}

describe("строгий CSV аудитории", () => {
  it("сохраняет ведущие нули, Unicode и кавычки, BOM/CRLF и порядок столбцов", () => {
    expect(parseAudienceCsv(bytes('\uFEFFsegment_key,external_id\r\nVIP-1,00027\r\n,"a,""b"""\r\nall,клиент-42\r\n'))).toEqual([
      { external_id: "00027", segment_key: "VIP-1", line: 2 },
      { external_id: 'a,"b"', segment_key: "all", line: 3 },
      { external_id: "клиент-42", segment_key: "all", line: 4 },
    ]);
  });
  it("принимает единственный столбец и ровно 128 Unicode-символов", () => {
    expect(parseAudienceCsv(bytes("external_id\n" + "я".repeat(128)))[0].external_id).toHaveLength(128);
  });
  it.each([
    ["", 1], ["segment_key\nall", 1], ["external_id,external_id\n1,2", 1],
    ["external_id,name\n1,test", 1], [" external_id\n1", 1], ["external_id\n", 2],
    ["external_id\n00027\n00027", 3], ["external_id\n x", 2], ["external_id\nx ", 2],
    ["external_id\n\u00a0x", 2], ["external_id\nx\tz", 2], ["external_id\nx\u0000z", 2],
    ["external_id\nx\u200bz", 2], ["external_id\n", 2], ["external_id\n\nx", 2],
    ["external_id\n" + "x".repeat(129), 2], ['external_id\n"unclosed', 2],
    ['external_id\nx"y', 2], ['external_id\n"x"tail', 2], ['external_id\n"x\ny"', 2],
    ["external_id,segment_key\nx, bad", 2], ["external_id,segment_key\nx,unknown,extra", 2],
    ["external_id,segment_key\nx", 2],
  ])("отклоняет некорректный файл без изменения ID: %j", (input, line) => {
    expect(failure(bytes(input))).toMatchObject({ status: 422, body: { code: "INVALID_CSV", line } });
  });
  it("находит физическую строку ошибки UTF-8", () => {
    expect(failure(Buffer.concat([bytes("external_id\nok\n"), Buffer.from([0xc3, 0x28])]))).toMatchObject({
      status: 422, body: { line: 3 },
    });
  });
  it("ограничивает байты и количество записей", () => {
    expect(failure(new Uint8Array(MAX_CSV_BYTES + 1))).toMatchObject({ status: 413 });
    expect(failure(bytes("external_id\n" + Array.from({ length: 10001 }, (_, n) => `id-${n}`).join("\n")))).toMatchObject({
      status: 422, body: { line: 10002 },
    });
  });
  it("принимает ровно 10 000 строк", () => {
    expect(parseAudienceCsv(bytes("external_id\n" + Array.from({ length: 10000 }, (_, n) => `000${n}`).join("\n")))).toHaveLength(10000);
  });
});
