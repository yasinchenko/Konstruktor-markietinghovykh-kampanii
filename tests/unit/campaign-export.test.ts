import { afterEach, describe, expect, it, vi } from "vitest";
import { campaignExportFile } from "../../artifacts/campaign-studio/lib/campaign-export";

afterEach(() => vi.unstubAllGlobals());

describe("декодирование файлов через фактический frontend SDK", () => {
  it.each([
    ["csv", "text/csv; charset=utf-8", "\uFEFFexternal_id\r\n00027\r\n"],
    ["html", "text/html; charset=utf-8", "<!doctype html><p>Чай</p>"],
    ["sms", "text/plain; charset=utf-8", "all: Скидка 10%"],
    ["json", "application/json", '{"campaign_number":27}'],
    ["zip", "application/zip", "PK\u0003\u0004"],
  ] as const)("%s возвращается Blob, а не текстом/объектом", async (format, mime, content) => {
    const fetcher = vi.fn().mockResolvedValue(new Response(content, { status: 200, headers: { "Content-Type": mime } }));
    vi.stubGlobal("fetch", fetcher);
    const blob = await campaignExportFile("00000000-0000-4000-8000-000000000027", format);
    expect(blob).toBeInstanceOf(Blob);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(new TextEncoder().encode(content));
    const url = URL.createObjectURL(blob);
    expect(url).toMatch(/^blob:/);
    URL.revokeObjectURL(url);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(String(fetcher.mock.calls[0][0])).toContain("format=" + format);
  });
});
