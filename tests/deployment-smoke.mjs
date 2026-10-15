import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { request } from 'node:http';
import { createServer } from 'node:net';

// Node fetch overrides Host; use HTTP directly to exercise the ingress host contract.
function probe(url, options={}) {
  return new Promise((resolveProbe,reject) => {
    const req=request(url,{headers:options.headers,signal:AbortSignal.timeout(3000)},res=>{
      const chunks=[]; res.on('data',chunk=>chunks.push(chunk)); res.on('end',()=>{
        const headers=new Headers();
        for(const [name,value] of Object.entries(res.headers)) for(const entry of Array.isArray(value)?value:[value]) if(entry!==undefined) headers.append(name,entry);
        resolveProbe(new Response(Buffer.concat(chunks),{status:res.statusCode,headers}));
      });
    }); req.once('error',reject); req.end();
  });
}

// This module is called only by the disposable database runner. No real email,
// cloud resources, production credentials or development orders are used.
export async function runDeploymentSmoke({ root, executable, runDirectory, connectionString, adminEmail, adminPassword, command, fresh }) {
  const release = resolve(process.env.SKINSHOP_RELEASE_DIRECTORY ?? resolve(root,'.tooling/releases/staging-20261014-r1'));
  const dll = resolve(release,'SkinShop.Api.dll');
  const manifest = JSON.parse((await readFile(resolve(release,'release-manifest.json'),'utf8')).replace(/^\uFEFF/,''));
  assert.ok(manifest.files.some(file=>file.path==='database/003_account_mail_leases.sql'));
  const { createHash } = await import('node:crypto');
  for (const file of manifest.files) {
    assert.ok(!file.path.includes('..') && !file.path.startsWith('/') && !file.path.includes('\\'));
    assert.equal(createHash('sha256').update(await readFile(resolve(release,file.path))).digest('hex'), file.sha256, 'Release file differs from its manifest.');
  }
  console.log('PASS published release contains compiled frontend and reviewed migrations with matching file fingerprints');
  const common = { ...process.env, ASPNETCORE_ENVIRONMENT:'Production', DOTNET_CLI_HOME:resolve(root,'.tooling/cli-home'),
    ConnectionStrings__SkinShop:connectionString, SkinShop__AdminEmail:adminEmail, SkinShop__AdminPassword:adminPassword };
  await command(executable,[dll,'--migrate'],common,'Disposable controlled production migration');
  await command(executable,[dll,'--migrate'],common,'Disposable migration replay');
  await command(executable,[dll,'--bootstrap-admin'],common,'Disposable explicit administrator bootstrap');
  console.log('PASS controlled migration replay and explicit administrator bootstrap run without web/email startup');
  const fixtureEnvironment = { ...common, SKINSHOP_TEST_CONNECTION:connectionString, SKINSHOP_TEST_DIRECTORY:runDirectory };
  const unitDll = resolve(root,'tests/SkinShop.Deployment.Tests/bin/Debug/net10.0/SkinShop.Deployment.Tests.dll');
  const output = await command(executable,[unitDll,'--database','--fixture-certificate'],fixtureEnvironment,'Disposable mail lease and configuration tests');
  console.log(output);
  const base = 'http://127.0.0.1:5083';
  await new Promise((done,reject)=>{const listener=createServer();listener.once('error',()=>reject(new Error('Deployment test port 5083 is already in use.')));listener.listen(5083,'127.0.0.1',()=>listener.close(done));});
  const environment = { ...common, SkinShop__AccountMailMode:'resend', SkinShop__ResendApiKey:'re_synthetic_never_sent', SkinShop__MailFrom:'test@example.invalid',
    SkinShop__PublicBaseUrl:'https://staging.example.invalid', AllowedHosts:'staging.example.invalid', SkinShop__TrustedProxies:'127.0.0.1;::1',
    SkinShop__DataProtectionPath:resolve(runDirectory,'production-keys'), SkinShop__DataProtectionCertificatePath:resolve(runDirectory,'fixture.pfx'), SkinShop__DataProtectionCertificatePassword:'synthetic-certificate-only' };
  let server;
  async function stop() {
    if (!server || server.exitCode!==null || server.signalCode!==null) return;
    const closed=new Promise(done=>server.once('close',done)); server.kill();
    await Promise.race([closed,setTimeout(10000,undefined,{ref:false})]);
    if (server.exitCode===null && server.signalCode===null) { server.kill('SIGKILL'); await closed; }
  }
  function launch(overrides={}) {
    server=spawn(executable,[dll,'--urls',base],{cwd:release,windowsHide:true,env:{...environment,...overrides},stdio:['ignore','pipe','pipe']});
    server.stdout.on('data',()=>{}); server.stderr.on('data',()=>{});
  }
  async function failClosed(overrides) {
    launch(overrides);
    try {
      const code=await Promise.race([new Promise(done=>server.once('exit',done)),setTimeout(10000,'still_running')]);
      assert.notEqual(code,'still_running','Unsafe production configuration must refuse startup.'); assert.notEqual(code,0);
    } finally { await stop(); }
  }
  await failClosed({SkinShop__AccountMailMode:'local'});
  await failClosed({SkinShop__ResendApiKey:''});
  await failClosed({SkinShop__DataProtectionCertificatePath:''});
  await failClosed({AllowedHosts:'*'});
  console.log('PASS Production refuses local mail, absent provider credentials, missing key encryption and wildcard hosts');
  launch();
  try {
    let ready=false; let readinessStatus='unreachable';
    for(let i=0;i<80;i++) {
      assert.equal(server.exitCode,null,'The published Production app exited before readiness.');
      try { const response=await probe(base+'/health/ready',{headers:{Host:'staging.example.invalid'}}); readinessStatus=String(response.status); if(response.status===200){ready=true;break;} } catch {}
      await setTimeout(200);
    }
    assert.ok(ready,`Published Production app never became ready (last status: ${readinessStatus}).`);
    const headers={Host:'staging.example.invalid','X-Forwarded-Proto':'https'};
    const catalog=await probe(base+'/api/catalog',{headers}); assert.equal(catalog.status,200);
    if(fresh) assert.deepEqual(await catalog.json(),[],'Production bootstrap must not insert demonstration products.');
    const session=await probe(base+'/api/account/session',{headers}); assert.equal(session.status,200);
    assert.ok(session.headers.getSetCookie().every(cookie=>/secure/i.test(cookie)));
    assert.equal((await probe(base+'/api/admin/orders',{headers})).status,401);
    assert.equal((await probe(base+'/health/ready',{headers:{Host:'untrusted.example.invalid'}})).status,400);
    const redirect=await probe(base+'/api/catalog',{headers:{Host:'staging.example.invalid'}}); assert.equal(redirect.status,307);
    const page=await probe(base+'/',{headers}); assert.equal(page.status,200); assert.match(await page.text(),/app\.js/);
    const script=await probe(base+'/app.js',{headers}); assert.equal(script.status,200);
    const keys=await readdir(environment.SkinShop__DataProtectionPath);
    assert.ok(keys.some(name=>name.endsWith('.xml')));
    for(const key of keys.filter(name=>name.endsWith('.xml'))) assert.match(await readFile(resolve(environment.SkinShop__DataProtectionPath,key),'utf8'),/encryptedSecret/);
    console.log('PASS published Production release serves the storefront, checks database readiness, protects admin access, enforces hosts/HTTPS and encrypts its key ring');
  } finally { await stop(); }
  console.log('Production-mode validation used synthetic secrets and mocked external email; no public staging deployment or real email was created.');
}
