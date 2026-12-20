// Worker الإشعارات (eta-callback): العنوان اللي بيتكتب في إعدادات الـERP على بوابة المصلحة.
// مش ورا Cloudflare Access (المصلحة هي اللي بتنادي)، فالحماية بالمفتاح ETA_CALLBACK_KEY (secret على الـWorker ده بس).
// بعد المفتاح، كل حاجة بتروح للـWorker الأساسي (eta-receipts) بالـRPC من جوه Cloudflare، ومفيش أي بيانات هنا.
import { handleCallback, type NotificationsTarget } from "../src/core/callback";

interface CallbackEnv {
  ETA_CALLBACK_KEY?: string;
  MAIN: NotificationsTarget;
}

export default {
  async fetch(req: Request, env: CallbackEnv): Promise<Response> {
    try { return await handleCallback(req, env.ETA_CALLBACK_KEY, env.MAIN); }
    catch (e) {
      // 5xx = المصلحة هتعيد الإشعار بعدين
      console.error("callback", e);
      return new Response(JSON.stringify({ error: "temporary failure" }), { status: 503, headers: { "content-type": "application/json" } });
    }
  },
};
