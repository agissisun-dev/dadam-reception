// Reuse the unchanged V13 cases. They deliberately rerun V13: ensure the
// V22 upgrade follows EACH application in this throwaway test fixture.
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {resolve,join} from 'node:path';
const root=resolve(process.env.RECONTACT_PROJECT_ROOT??'.');const dir=await mkdtemp(join(process.env.V22_FIXTURE_TMP??tmpdir(),'v22-manual-'));
try {await mkdir(join(dir,'supabase'));const file=f=>readFile(join(root,'supabase',f),'utf8');
 const v12='schema-v12-recontact-s-only.sql',v13='schema-v13-hospital-sms-relay.sql';
 const fixture=await file('test-v22-synthetic-fixture.sql');
 const settings=fixture.match(/create table public\.appointment_settings[^;]+;/i)?.[0];if(!settings)throw Error('Missing synthetic settings fixture');
 await writeFile(join(dir,'supabase',v12),await file(v12));
 await writeFile(join(dir,'supabase',v13),(await file(v13))+'\n'+settings.replace('create table','create table if not exists')+'\n'+(await file('schema-v22-appointment-sms-automation.sql')));
 process.env.RECONTACT_PROJECT_ROOT=dir;await import('./test-hospital-sms-db.mjs');
} finally {await rm(dir,{recursive:true,force:true})}
