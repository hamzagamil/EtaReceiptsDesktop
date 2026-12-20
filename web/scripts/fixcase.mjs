// على ويندوز: لو الفولدر مفتوح بـ c:\ بدل C:\، Vite/Vitest بيحمّلوا نفس الملفات مرتين ويقعوا.
// بنشغّل الأمر من نفس الفولدر بحرف الدرايف كابيتال، وبنصلّح نفس الحاجة في PATH (npm بيحط node_modules\.bin فيه).
import { spawnSync } from "node:child_process";

const up = p => p.replace(/^[a-z]:/, d => d.toUpperCase());
const cwd = up(process.cwd());
const env = { ...process.env };
for (const k of Object.keys(env)) if (k.toLowerCase() === "path") env[k] = env[k].split(";").map(up).join(";");
const [cmd, ...args] = process.argv.slice(2);
const r = spawnSync(cmd, args, { cwd, env, stdio: "inherit", shell: true });
process.exit(r.status ?? 1);
