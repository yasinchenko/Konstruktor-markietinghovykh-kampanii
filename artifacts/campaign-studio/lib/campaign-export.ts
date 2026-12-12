import { exportCampaign, type ExportCampaignFormat } from "@workspace/api-client-react";

// The generated return type alone does not select the fetcher's runtime decoder.
// Every download must be a Blob, including JSON and text MIME types.
export function campaignExportFile(id: string, format: ExportCampaignFormat): Promise<Blob> {
  return exportCampaign(id, { format }, { responseType: "blob" });
}
