import { reloadPage } from "../../shared/browser/reload-page";
import type { Failure } from "./card-data";

/**
 * What to say of a file that could not be read, and the way out. A failed
 * request is asked again. A file that is gone belongs to a generation the
 * server has replaced: the page opens again at its URL, which keeps the
 * chosen card or prefecture, and reads the generation served now.
 */
export function recovery(failure: Failure | undefined, retry: () => void) {
  return failure === "gone"
    ? {
        error:
          "カード情報が更新されました。再読み込みして最新の情報を表示してください。",
        action: "再読み込み",
        retry: reloadPage,
      }
    : failure
      ? {
          error: "カード情報を読み込めませんでした。通信を確認してください。",
          action: "再試行",
          retry,
        }
      : { error: "", action: "再試行", retry };
}
