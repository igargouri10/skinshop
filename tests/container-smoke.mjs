import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { setTimeout } from 'node:timers/promises';

const root=resolve(import.meta.dirname,'..');
const id=randomUUID().replaceAll('-','');
const prefix=`skinshop-test-${id}`;
const network=`${prefix}-network`, database=`${prefix}-db`, app=`${prefix}-app`, keys=`${prefix}-keys`;
const client=`${prefix}-client`;
const clientImage='node:24.14.1-bookworm-slim@sha256:b506e7321f176aae77317f99d67a24b272c1f09f1d10f1761f2773447d8da26c';
const fixtureRoot=resolve(root,'.tooling/test-runs'), directory=resolve(fixtureRoot,id);
const image=process.env.SKINSHOP_CONTAINER_IMAGE ?? 'skinshop:staging-20261014-r1';
assert.match(image,/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]+$/);
const pgImage=process.env.SKINSHOP_TEST_POSTGRES_IMAGE ?? 'postgres:18.6@sha256:74935e72241653ca55e0414067e6d8763aceb8a810eb51b452253ec3dcfc4336';
const label='skinshop.disposable-test='+id;
const created={};
async function command(executable,args,env=process.env,input) {
  return new Promise((done,reject)=>{
    const child=spawn(executable,args,{cwd:root,windowsHide:true,env,stdio:[input===undefined?'ignore':'pipe','pipe','pipe']});
    if(input!==undefined) child.stdin.end(input);
    let output=''; child.stdout.on('data',b=>output+=String(b)); child.stderr.on('data',()=>{});
    child.once('error',()=>reject(new Error('A container test command could not start.')));
    child.once('close',code=>code===0?done(output.trim()):reject(new Error(`Container test command ${args[0]} failed (exit ${code}); private output withheld.`)));
  });
}
const docker=(...args)=>command('docker',args);
async function probe(path,headers={}) {
  const script="const http=require('node:http');const req=http.request('http://"+app+":8080'+process.argv[1],{headers:JSON.parse(process.argv[2]),timeout:3000},res=>{let text='';res.on('data',b=>text+=b);res.on('end',()=>console.log(JSON.stringify({status:res.statusCode,headers:res.headers,text})));});req.on('error',()=>process.exit(1));req.on('timeout',()=>req.destroy());req.end();";
  return JSON.parse(await docker('exec',client,'node','-e',script,path,JSON.stringify(headers)));
}
async function ownedRemove(kind,name) {
  if(!created[name])return;
  const args=kind==='container'?['inspect',name]:[kind,'inspect',name];
  const [record]=JSON.parse(await docker(...args));
  const labels=kind==='container'?record.Config.Labels:record.Labels;
  assert.equal(labels?.['skinshop.disposable-test'],id,'Refusing to remove a resource owned by another task.');
  if(kind==='container')await docker('rm','--force','--volumes',name);
  else await docker(kind,'rm',name);
}
try {
  await mkdir(directory,{recursive:true});
  const localDotnet=resolve(root,process.platform==='win32'?'.tooling/dotnet/dotnet.exe':'.tooling/dotnet/dotnet');
  const dotnet=process.env.DOTNET_EXE ?? (existsSync(localDotnet)?localDotnet:'dotnet');
  await command(dotnet,[resolve(root,'tests/SkinShop.Deployment.Tests/bin/Debug/net10.0/SkinShop.Deployment.Tests.dll'),'--fixture-certificate'],{...process.env,SKINSHOP_TEST_DIRECTORY:directory});
  const password=randomBytes(32).toString('hex');
  const dbEnv=resolve(directory,'postgres.env');
  await writeFile(dbEnv,`POSTGRES_PASSWORD=${password}\nPOSTGRES_DB=skinshop_fixture\n`,{mode:0o600});
  await docker('network','create','--internal','--label',label,network);created[network]=true;
  await docker('volume','create','--label',label,keys);created[keys]=true;
  await docker('run','--detach','--name',database,'--label',label,'--network',network,'--env-file',dbEnv,pgImage);created[database]=true;
  let dbReady=false;
  for(let i=0;i<60;i++){try{await docker('exec',database,'pg_isready','-U','postgres','-d','skinshop_fixture');dbReady=true;break;}catch{}await setTimeout(500);}
  assert.ok(dbReady,'Disposable PostgreSQL container never became ready.');
  const secrets=resolve(directory,'secrets');await mkdir(secrets);
  // Synthetic fixture files must be readable by the image's unprivileged UID.
  await writeFile(resolve(secrets,'ConnectionStrings__SkinShop'),`Host=${database};Database=skinshop_fixture;Username=postgres;Password=${password}`,{mode:0o444});
  await writeFile(resolve(secrets,'SkinShop__AdminPassword'),'Synthetic!'+randomBytes(24).toString('hex'),{mode:0o444});
  await writeFile(resolve(secrets,'SkinShop__ResendApiKey'),'re_synthetic_never_sent',{mode:0o444});
  const mount=['--mount',`type=bind,source=${secrets},target=/run/secrets,readonly`];
  for(const step of ['--migrate','--migrate']){
    await docker('run','--rm','--network',network,...mount,'--env','SkinShop__AdminEmail=admin@example.invalid',image,step);
  }
  await command('docker',['exec','--interactive',database,'psql','-U','postgres','-d','skinshop_fixture','--set','ON_ERROR_STOP=1'],process.env,
    `CREATE ROLE skinshop_fixture_runtime LOGIN PASSWORD '${password}'; GRANT CONNECT ON DATABASE skinshop_fixture TO skinshop_fixture_runtime; GRANT USAGE ON SCHEMA public TO skinshop_fixture_runtime; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO skinshop_fixture_runtime; GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO skinshop_fixture_runtime; REVOKE INSERT,UPDATE,DELETE ON shop_schema_migrations FROM skinshop_fixture_runtime;`);
  await rm(resolve(secrets,'ConnectionStrings__SkinShop'));
  await writeFile(resolve(secrets,'ConnectionStrings__SkinShop'),`Host=${database};Database=skinshop_fixture;Username=skinshop_fixture_runtime;Password=${password}`,{mode:0o444});
  await docker('run','--rm','--network',network,...mount,'--env','SkinShop__AdminEmail=admin@example.invalid',image,'--bootstrap-admin');
  const restricted=await docker('exec',database,'psql','-U','postgres','-d','skinshop_fixture','-At','-c',"SELECT rolsuper OR rolcreatedb OR rolcreaterole,has_schema_privilege('skinshop_fixture_runtime','public','CREATE'),has_table_privilege('skinshop_fixture_runtime','shop_schema_migrations','INSERT,UPDATE,DELETE') FROM pg_roles WHERE rolname='skinshop_fixture_runtime';");
  assert.equal(restricted,'f|f|f');
  console.log('PASS Linux image applies and replays migrations and explicitly bootstraps its administrator');
  await rm(resolve(secrets,'SkinShop__AdminPassword'));
  const [net]=JSON.parse(await docker('network','inspect',network));assert.equal(net.Internal,true);
  await docker('run','--detach','--name',client,'--label',label,'--network',network,'--read-only','--cap-drop','ALL',clientImage,'node','-e','setInterval(()=>{},1000)');created[client]=true;
  const [clientState]=JSON.parse(await docker('inspect',client));const proxy=clientState.NetworkSettings.Networks[network].IPAddress;
  const appEnv=resolve(directory,'app.env');
  await writeFile(appEnv,[
    'ASPNETCORE_ENVIRONMENT=Staging','AllowedHosts=staging.example.invalid',
    'SkinShop__PublicBaseUrl=https://staging.example.invalid','SkinShop__AccountMailMode=resend',
    'SkinShop__MailFrom=test@example.invalid',`SkinShop__TrustedProxies=${proxy};127.0.0.1;::1`,
    'SkinShop__DataProtectionCertificatePath=/fixture/fixture.pfx',
    'SkinShop__DataProtectionCertificatePassword=synthetic-certificate-only'
  ].join('\n')+'\n',{mode:0o600});
  await docker('run','--detach','--name',app,'--label',label,'--network',network,'--read-only','--tmpfs','/tmp',
    '--cap-drop','ALL','--security-opt','no-new-privileges:true',
    '--env-file',appEnv,...mount,'--mount',`type=bind,source=${resolve(directory,'fixture.pfx')},target=/fixture/fixture.pfx,readonly`,
    '--mount',`type=volume,source=${keys},target=/var/lib/skinshop/keys`,image);created[app]=true;
  let ready=false;
  for(let i=0;i<60;i++){try{await docker('exec',app,'dotnet','SkinShop.Api.dll','--healthcheck');ready=true;break;}catch{}await setTimeout(500);}
  assert.ok(ready,'Linux container failed its readiness probe.');
  const headers={Host:'staging.example.invalid','X-Forwarded-Proto':'https'};
  assert.equal((await probe('/health/ready',headers)).status,200);
  const catalog=await probe('/api/catalog',headers);assert.equal(catalog.status,200);assert.deepEqual(JSON.parse(catalog.text),[]);
  const page=await probe('/',headers);assert.equal(page.status,200);assert.match(page.text,/app\.js/);
  assert.equal((await probe('/app.js',headers)).status,200);
  assert.equal((await probe('/api/admin/orders',headers)).status,401);
  const session=await probe('/api/account/session',headers);assert.equal(session.status,200);
  assert.ok(session.headers['set-cookie']?.length>0);assert.ok(session.headers['set-cookie'].every(cookie=>/; secure/i.test(cookie)));
  assert.equal((await probe('/health/ready',{Host:'wrong.example.invalid'})).status,400);
  assert.equal((await probe('/api/catalog',{Host:'staging.example.invalid'})).status,307);
  const [configuration]=JSON.parse(await docker('inspect',app));
  assert.notEqual(configuration.Config.User,'root');assert.ok(configuration.Config.User);
  assert.equal(configuration.HostConfig.ReadonlyRootfs,true);
  assert.ok(configuration.HostConfig.CapDrop.includes('ALL'));
  const encrypted=await docker('exec',app,'sh','-c','grep -l encryptedSecret /var/lib/skinshop/keys/*.xml');assert.ok(encrypted);
  await docker('restart',app);
  let resumed=false;for(let i=0;i<40;i++){try{await docker('exec',app,'dotnet','SkinShop.Api.dll','--healthcheck');resumed=true;break;}catch{}await setTimeout(500);}
  assert.ok(resumed);assert.equal((await probe('/',headers)).status,200);
  console.log('PASS Linux staging container serves frontend/API, protects admin, enforces hosts/HTTPS, encrypts persistent keys and survives restart');
  const fingerprint="SELECT md5((SELECT jsonb_agg(to_jsonb(u) ORDER BY id)::text FROM shop_admin_users u) || (SELECT jsonb_agg(to_jsonb(m) ORDER BY version)::text FROM shop_schema_migrations m));";
  const original=await docker('exec',database,'psql','-U','postgres','-d','skinshop_fixture','-At','-c',fingerprint);
  await docker('exec',database,'pg_dump','-U','postgres','-d','skinshop_fixture','--format=custom','--file=/tmp/skinshop-fixture.dump');
  await docker('exec',database,'createdb','-U','postgres','skinshop_restored_fixture');
  await docker('exec',database,'pg_restore','-U','postgres','--dbname=skinshop_restored_fixture','--exit-on-error','--no-owner','/tmp/skinshop-fixture.dump');
  assert.equal(await docker('exec',database,'psql','-U','postgres','-d','skinshop_restored_fixture','-At','-c',fingerprint),original);
  const products=await docker('exec',database,'psql','-U','postgres','-d','skinshop_restored_fixture','-At','-c','SELECT count(*) FROM shop_admin_products;');assert.equal(products,'0');
  console.log('PASS disposable PostgreSQL dump restores migration and administrator records into a separate database');
  console.log('PASS non-root read-only runtime runs without capabilities on an isolated network; no real email can be sent');
  console.log('Container image: '+(await docker('image','inspect',image,'--format','{{.Id}}')));
} finally {
  // Remove only UUID-named resources whose ownership labels match this run.
  for(const [kind,name] of [['container',app],['container',client],['container',database],['volume',keys],['network',network]])await ownedRemove(kind,name);
  assert.ok(directory.startsWith(fixtureRoot+sep)&&/^[a-f0-9]{32}$/.test(id));
  await rm(directory,{recursive:true,force:true});
}
console.log('Disposable container resources removed. Development orders, images and volumes were preserved.');
