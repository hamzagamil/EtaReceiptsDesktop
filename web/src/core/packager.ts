// تقسيم الإيصالات على ملفات JSON وZIP جوه حدود صفحة Upload Receipts. نسخة من SubmissionPackager.cs.
// كل ملف = submission بنفس شكل جسم طلب الـAPI: {"receipts":[...],"signatures":[]}.
// الترتيب محفوظ (ترتيب الإصدار) عشان سلسلة previousUUID.
import { zipSync, strToU8 } from "fflate";
import type { ReceiptRecord } from "./model";

export interface UploadLimits {
  maxFilesPerZip: number;
  maxReceiptsPerFile: number;
  maxFileBytes: number;
  maxZipBytes: number;
}

export const defaultLimits: UploadLimits = {
  maxFilesPerZip: 100,
  maxReceiptsPerFile: 500,
  maxFileBytes: 2560 * 1024,
  maxZipBytes: 25 * 1024 * 1024,
};

const enc = new TextEncoder();
export const utf8Bytes = (s: string) => enc.encode(s).length;

export interface SubmissionFile { name: string; receipts: ReceiptRecord[]; json: string; bytes: number; }

export function submissionJson(receipts: Iterable<Pick<ReceiptRecord, "documentJson">>): string {
  return '{"receipts":[' + [...receipts].map(r => r.documentJson).join(",") + '],"signatures":[]}';
}

const pad3 = (n: number) => String(n).padStart(3, "0");

export function splitIntoFiles(receipts: readonly ReceiptRecord[], limits: UploadLimits = defaultLimits): SubmissionFile[] {
  const files: SubmissionFile[] = [];
  let current: ReceiptRecord[] = [];
  const overhead = utf8Bytes(submissionJson([]));
  let size = overhead;

  const flush = () => {
    if (current.length === 0) return;
    const json = submissionJson(current);
    files.push({ name: `submission-${pad3(files.length + 1)}.json`, receipts: current, json, bytes: utf8Bytes(json) });
    current = [];
    size = overhead;
  };

  for (const r of receipts) {
    const one = utf8Bytes(r.documentJson);
    if (overhead + one > limits.maxFileBytes) throw new Error(`الإيصال ${r.receiptNumber} لوحده أكبر من حد ملف الـJSON`);
    let add = one + (current.length > 0 ? 1 : 0);
    if (current.length >= limits.maxReceiptsPerFile || size + add > limits.maxFileBytes) flush();
    add = one + (current.length > 0 ? 1 : 0);
    current.push(r);
    size += add;
  }
  flush();
  return files;
}

/** يجمّع الملفات في مجموعات، كل مجموعة = ZIP واحد. */
export function groupIntoZips(files: readonly SubmissionFile[], limits: UploadLimits = defaultLimits): SubmissionFile[][] {
  const zips: SubmissionFile[][] = [];
  let current: SubmissionFile[] = [];
  let size = 0;
  for (const f of files) {
    if (current.length >= limits.maxFilesPerZip || (current.length > 0 && size + f.bytes > limits.maxZipBytes)) {
      zips.push(current); current = []; size = 0;
    }
    current.push(f);
    size += f.bytes;
  }
  if (current.length > 0) zips.push(current);
  return zips;
}

export interface ZipPackage { name: string; bytes: Uint8Array; files: SubmissionFile[]; receiptCount: number; }

function stampOf(now: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}

/** بيعمل ملفات الـZIP في الذاكرة بالترتيب اللي لازم تترفع بيه. */
export function buildZips(receipts: readonly ReceiptRecord[], now: Date | string, limits: UploadLimits = defaultLimits): ZipPackage[] {
  if (receipts.length === 0) return [];
  const groups = groupIntoZips(splitIntoFiles(receipts, limits), limits);
  // ممكن يتبعت الختم جاهز (مثلاً بتوقيت القاهرة من الـWorker)
  const stamp = typeof now === "string" ? now : stampOf(now);
  return groups.map((g, i) => {
    // الأسماء جوه كل ZIP بتبدأ من 001
    const files = g.map((f, j) => ({ ...f, name: `submission-${pad3(j + 1)}.json` }));
    const bytes = zipSync(Object.fromEntries(files.map(f => [f.name, strToU8(f.json)])), { level: 9 });
    if (bytes.length > limits.maxZipBytes) throw new Error("ملف الـZIP طلع أكبر من 25 ميجا");
    return { name: `eta-receipts-${stamp}-${String(i + 1).padStart(2, "0")}.zip`, bytes, files, receiptCount: files.reduce((n, f) => n + f.receipts.length, 0) };
  });
}
