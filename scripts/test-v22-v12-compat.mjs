// Re-run the unmodified V12 S-only suite with the exact V22 consent triggers,
// linker and opt-out installed after EVERY V12 migration replay. The baseline
// V12 fixture intentionally has no outbox/relay tables. Full V22 migration is
// independently exercised by test-v22-appointment-sms-db.mjs.
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {resolve,join} from 'node:path';
const root=resolve(process.env.RECONTACT_PROJECT_ROOT??'.'),dir=await mkdtemp(join(process.env.V22_FIXTURE_TMP??tmpdir(),'v22-v12-'));
try {
 const v12='schema-v12-recontact-s-only.sql',file=f=>readFile(join(root,'supabase',f),'utf8');
 const v22=await file('schema-v22-appointment-sms-automation.sql');
 const start=v22.indexOf('-- Consent lock namespace'),end=v22.indexOf('-- Never link by name.',start);
 if(start<0||end<=start||!v22.slice(start,end).includes('function public.recontact_link_phone(')||!v22.slice(start,end).includes('function public.recontact_opt_out('))throw Error('Missing V22 consent block');
 await mkdir(join(dir,'supabase'));await writeFile(join(dir,'supabase',v12),(await file(v12))+'\n'+v22.slice(start,end));
 process.env.RECONTACT_PROJECT_ROOT=dir;await import('./test-recontact-s-only-db.mjs');
}finally{await rm(dir,{recursive:true,force:true})}
