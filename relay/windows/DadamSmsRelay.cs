using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Reflection;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]
namespace DadamSmsRelay {
public sealed class ClinicConfig {
 public string token = ""; public string mobile = ""; public string clinic = "";
}
public sealed class Settings {
 public string device_id = Guid.NewGuid().ToString(); public string api_key = ""; public string api_secret = "";
 public string supabase_url = ""; public string anon_key = ""; public string public_ip = "";
 public bool automatic_opt_in = false; public string expected_provider_account_id = "";
 public Dictionary<string,ClinicConfig> clinics = new Dictionary<string,ClinicConfig>();
}
public sealed class Job {
 public string id; public string lease_id; public string clinic; public string sender_kind;
 public bool automatic; public string automation_kind;
 public string to_phone; public string from_phone; public string text; public string sms_type; public string not_after;
}
public sealed class Receipt {
 public string id; public string lease_id; public string clinic; public string outcome; public string message_id; public string error_code;
}
public sealed class Result { public string outcome; public string message_id; public string code; }
public static class Json {
 public static string Write(object o) { return new JavaScriptSerializer {MaxJsonLength=65536, RecursionLimit=20}.Serialize(o); }
 public static T Read<T>(string s) { return new JavaScriptSerializer {MaxJsonLength=65536, RecursionLimit=20}.Deserialize<T>(s); }
 public static Dictionary<string,object> Map(string s) { return Read<Dictionary<string,object>>(s); }
 public static string Str(Dictionary<string,object> m,string k) { object v; return m!=null && m.TryGetValue(k,out v) && v is string ? (string)v : ""; }
 public static bool Bool(Dictionary<string,object> m,string k) { object v; return m!=null && m.TryGetValue(k,out v) && v is bool && (bool)v; }
}
public static class Security {
 public static string RandomToken() { byte[] b=new byte[32]; using(var r=RandomNumberGenerator.Create())r.GetBytes(b); return Convert.ToBase64String(b).TrimEnd('=').Replace('+','-').Replace('/','_'); }
 public static string Hash(string s) { using(var h=SHA256.Create()) return Hex(h.ComputeHash(Encoding.UTF8.GetBytes(s))); }
 public static string Hex(byte[] b) { return BitConverter.ToString(b).Replace("-","").ToLowerInvariant(); }
 public static bool FixedEquals(string a,string b) { if(a==null||b==null)return false; int d=a.Length^b.Length; for(int i=0;i<Math.Min(a.Length,b.Length);i++)d|=a[i]^b[i]; return d==0; }
 public static bool Sandbox(string local,string profile,string startup,string executable) {
  string all=(local+"|"+profile+"|"+executable).ToLowerInvariant();
  return String.IsNullOrWhiteSpace(local)||String.IsNullOrWhiteSpace(profile)||String.IsNullOrWhiteSpace(startup)||all.Contains("runtimehome")||all.Contains("asidesandbox")||all.Contains("atyourside.aside")||all.Contains(@"windows\system32\config\systemprofile");
 }
 public static void RequireHost() {
  string startup=Environment.GetFolderPath(Environment.SpecialFolder.Startup);
  if(Sandbox(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),startup,Application.ExecutablePath)||!Directory.Exists(startup))
   throw new InvalidOperationException("HOST_REQUIRED: sandbox/empty Startup profile refused. Run the installer yourself on the actual Windows user desktop.");
 }
 public static bool AutoRecipient(string s){return Phone(s)&&((s.StartsWith("010",StringComparison.Ordinal)&&s.Length==11)||(s.StartsWith("01",StringComparison.Ordinal)&&"16789".IndexOf(s[2])>=0&&(s.Length==10||s.Length==11)));}
 public static bool AccountId(string s){return s!=null&&s.Length==14&&s.All(c=>c>='0'&&c<='9');}
 public static bool Phone(string s) { return !String.IsNullOrEmpty(s)&&s.Length>=8&&s.Length<=15&&s.All(c=>c>='0'&&c<='9'); }
 public static bool ProductionCloud(string value) { Uri u; return Uri.TryCreate(value,UriKind.Absolute,out u)&&u.Scheme=="https"&&u.Port==443&&u.UserInfo==""&&u.Query==""&&u.Fragment==""&&u.AbsolutePath=="/"&&u.Host.EndsWith(".supabase.co",StringComparison.OrdinalIgnoreCase)&&u.Host.Length>12; }
 public static bool AnonKey(string value) { if(value!=null&&System.Text.RegularExpressions.Regex.IsMatch(value,@"^sb_publishable_[A-Za-z0-9_-]+$"))return true; try { var parts=value.Split('.'); if(parts.Length!=3)return false; string p=parts[1].Replace('-','+').Replace('_','/');p=p.PadRight((p.Length+3)/4*4,'=');return Json.Str(Json.Map(Encoding.UTF8.GetString(Convert.FromBase64String(p))),"role")=="anon"; }catch{return false;} }
 public static bool PublicIp(string value) { IPAddress a; if(!IPAddress.TryParse(value,out a)||IPAddress.IsLoopback(a))return false; byte[] b=a.GetAddressBytes(); if(b.Length==4)return b[0]!=0&&b[0]!=10&&b[0]!=127&&b[0]<224&&!(b[0]==169&&b[1]==254)&&!(b[0]==172&&b[1]>=16&&b[1]<=31)&&!(b[0]==192&&b[1]==168)&&!(b[0]==100&&b[1]>=64&&b[1]<=127); return !a.IsIPv6LinkLocal&&!a.IsIPv6SiteLocal&&!a.IsIPv6Multicast&&!a.Equals(IPAddress.IPv6None)&&!a.IsIPv4MappedToIPv6&&(b[0]&0xfe)!=0xfc; }
}
public sealed class Store {
 public readonly string Root; readonly bool synthetic; public Store(string root,bool testOnly=false) { Root=root; synthetic=testOnly; EnsureDirectory(root); EnsureDirectory(Path.Combine(root,"receipts")); }
 void EnsureDirectory(string p){if(Directory.Exists(p)&&!synthetic){if((File.GetAttributes(p)&FileAttributes.ReparsePoint)!=0)throw new InvalidDataException("PRIVATE_DIRECTORY_UNSAFE");var acl=Directory.GetAccessControl(p);var rules=acl.GetAccessRules(true,true,typeof(SecurityIdentifier)).Cast<FileSystemAccessRule>();if(!User.Equals(acl.GetOwner(typeof(SecurityIdentifier)))||!acl.AreAccessRulesProtected||!rules.Any(r=>User.Equals(r.IdentityReference)&&r.AccessControlType==AccessControlType.Allow)||rules.Any(r=>!User.Equals(r.IdentityReference)&&r.AccessControlType==AccessControlType.Allow))throw new InvalidDataException("PRIVATE_DIRECTORY_ACL");return;}Directory.CreateDirectory(p);PrivateDirectory(p);}
 void PrivateDirectory(string p){try{ProtectDirectory(p);}catch(UnauthorizedAccessException){if(!synthetic)throw;}}
 void PrivateFile(string p){try{ProtectFile(p);}catch(UnauthorizedAccessException){if(!synthetic)throw;}}
 static SecurityIdentifier User { get { return WindowsIdentity.GetCurrent().User; } }
 static void ProtectDirectory(string path) { var a=new DirectorySecurity(); a.SetOwner(User); a.SetAccessRuleProtection(true,false); a.AddAccessRule(new FileSystemAccessRule(User,FileSystemRights.FullControl,InheritanceFlags.ContainerInherit|InheritanceFlags.ObjectInherit,PropagationFlags.None,AccessControlType.Allow)); Directory.SetAccessControl(path,a); }
 static void ProtectFile(string path) { var a=new FileSecurity(); a.SetOwner(User); a.SetAccessRuleProtection(true,false); a.AddAccessRule(new FileSystemAccessRule(User,FileSystemRights.FullControl,AccessControlType.Allow)); File.SetAccessControl(path,a); }
 public void Save(string name,object value) { string file=Path.Combine(Root,name); byte[] plain=Encoding.UTF8.GetBytes(Json.Write(value)); byte[] crypt; try { crypt=ProtectedData.Protect(plain,null,DataProtectionScope.CurrentUser); } finally { Array.Clear(plain,0,plain.Length); } string temp=file+".new"; using(var f=new FileStream(temp,FileMode.Create,FileAccess.Write,FileShare.None,4096,FileOptions.WriteThrough)){f.Write(crypt,0,crypt.Length);f.Flush(true);} PrivateFile(temp); if(File.Exists(file))File.Replace(temp,file,null,synthetic);else File.Move(temp,file); PrivateFile(file); }
 public T Read<T>(string name) { byte[] plain=ProtectedData.Unprotect(File.ReadAllBytes(Path.Combine(Root,name)),null,DataProtectionScope.CurrentUser); try{return Json.Read<T>(Encoding.UTF8.GetString(plain));}finally{Array.Clear(plain,0,plain.Length);} }
 public string ReceiptName(Receipt r) { Guid id; if(!Guid.TryParse(r.id,out id))throw new InvalidDataException("invalid job id"); return Path.Combine("receipts",id.ToString("D")+".dat"); }
 public void Journal(Receipt r) { Save(ReceiptName(r),r); }
 public List<Receipt> Receipts() { var list=new List<Receipt>(); foreach(string p in Directory.GetFiles(Path.Combine(Root,"receipts"),"*.dat"))list.Add(Read<Receipt>(Path.Combine("receipts",Path.GetFileName(p)))); return list; }
 public void Ack(Receipt r) { File.Delete(Path.Combine(Root,ReceiptName(r))); }
}
public sealed class Wire : IDisposable {
 public const string Vendor="https://api.solapi.com/messages/v4/send";
 readonly HttpClient client; readonly bool test; readonly string rpcBase; readonly string vendor; readonly Settings cfg;
 public Wire(Settings c,bool testing,string rpc,string send) {
  cfg=c; test=testing; rpcBase=rpc; vendor=send;
  if(testing) { EnsureLoopback(rpc);EnsureLoopback(send); }
  else if(!Security.ProductionCloud(c.supabase_url)||rpc!=c.supabase_url.TrimEnd('/')+"/rest/v1/rpc/"||send!=Vendor)throw new InvalidOperationException("production endpoint guard");
  client=new HttpClient(new HttpClientHandler {AllowAutoRedirect=false,UseProxy=!testing}); client.Timeout=TimeSpan.FromSeconds(12); client.DefaultRequestHeaders.ExpectContinue=false;
 }
 public static void EnsureLoopback(string value) { Uri u; if(!Uri.TryCreate(value,UriKind.Absolute,out u)||u.Scheme!="http"||u.Host!="127.0.0.1"||u.UserInfo!="")throw new InvalidOperationException("self-test loopback-only guard"); }
 public async Task<T> Rpc<T>(string method,object data) {
  if(!(new[]{"sms_relay_heartbeat","sms_relay_claim","sms_relay_begin","sms_relay_finish"}).Contains(method))throw new InvalidOperationException("rpc guard");
  using(var req=new HttpRequestMessage(HttpMethod.Post,rpcBase+method)) {
   req.Headers.Add("apikey",cfg.anon_key); if(!cfg.anon_key.StartsWith("sb_publishable_",StringComparison.Ordinal))req.Headers.TryAddWithoutValidation("Authorization","Bearer "+cfg.anon_key); req.Content=new StringContent(Json.Write(data),Encoding.UTF8,"application/json");
   using(var res=await client.SendAsync(req).ConfigureAwait(false)) { if(!res.IsSuccessStatusCode)throw new IOException("RPC_HTTP_"+(int)res.StatusCode); string body=await Bounded(res).ConfigureAwait(false); if(typeof(T)==typeof(Job)&&body.Trim()!="null"){var envelope=Json.Map(body);object flag;if(envelope.TryGetValue("automatic",out flag)&&!(flag is bool))throw new InvalidDataException("JOB_AUTOMATIC_SCHEMA");}return Json.Read<T>(body); }
  }
 }
 public static async Task<string> Bounded(HttpResponseMessage r) { using(var stream=await r.Content.ReadAsStreamAsync().ConfigureAwait(false)){using(var b=new MemoryStream()){byte[] chunk=new byte[4096];int n; while((n=await stream.ReadAsync(chunk,0,chunk.Length).ConfigureAwait(false))>0){if(b.Length+n>65536)throw new IOException("response too large");b.Write(chunk,0,n);}return Encoding.UTF8.GetString(b.ToArray());}} }
 public string Auth() { string date=DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ",CultureInfo.InvariantCulture);string salt=Security.RandomToken();string sig;using(var h=new HMACSHA256(Encoding.UTF8.GetBytes(cfg.api_secret)))sig=Security.Hex(h.ComputeHash(Encoding.UTF8.GetBytes(date+salt)));return "HMAC-SHA256 apiKey="+cfg.api_key+", date="+date+", salt="+salt+", signature="+sig; }
 public async Task<Result> Send(Job j) {
  try { using(var req=new HttpRequestMessage(HttpMethod.Post,vendor)) {
   req.Headers.TryAddWithoutValidation("Authorization",Auth()); req.Content=new StringContent(Json.Write(new {message=new {to=j.to_phone,from=j.from_phone,text=j.text,type=j.sms_type}}),Encoding.UTF8,"application/json");
   using(var res=await client.SendAsync(req).ConfigureAwait(false))return Classify((int)res.StatusCode,await Bounded(res).ConfigureAwait(false));
  }}catch{return new Result{outcome="unknown",message_id="",code="VENDOR_NETWORK_OR_FORMAT"};}
 }
 public static Result Classify(int http,string body) {
  if(http>=400&&http<500)return new Result{outcome="failed",message_id="",code="VENDOR_HTTP_4XX"};
  if(http<200||http>=300)return new Result{outcome="unknown",message_id="",code="VENDOR_HTTP_UNCERTAIN"};
  try {var m=Json.Map(body);string status=Json.Str(m,"statusCode");string id=Json.Str(m,"messageId");if(status=="2000"&&!String.IsNullOrWhiteSpace(id)&&id.Length<=256)return new Result{outcome="accepted",message_id=id,code="ACCEPTED"};if(status.Length==4&&status.All(Char.IsDigit)&&status!="2000")return new Result{outcome="failed",message_id="",code="VENDOR_STATUS_"+status};}catch{}
  return new Result{outcome="unknown",message_id="",code="VENDOR_MALFORMED_2XX"};
 }
 public Task<string> VerifyGet(string kind) { string url; bool auth=true; if(kind=="ip"){url="https://api.ipify.org?format=json";auth=false;}else if(kind=="senders")url="https://api.solapi.com/senderid/v1/numbers";else if(kind=="balance")url="https://api.solapi.com/cash/v1/balance";else throw new InvalidOperationException("verification kind guard");return Get(test?rpcBase+"verify/"+kind:url,auth); }
 public async Task<string> Get(string url,bool auth) {
  if(test)EnsureLoopback(url); else if(url!="https://api.ipify.org?format=json"&&url!="https://api.solapi.com/senderid/v1/numbers"&&url!="https://api.solapi.com/cash/v1/balance")throw new InvalidOperationException("GET endpoint guard");
  using(var req=new HttpRequestMessage(HttpMethod.Get,url)){if(auth)req.Headers.TryAddWithoutValidation("Authorization",Auth());using(var res=await client.SendAsync(req).ConfigureAwait(false)){if(!res.IsSuccessStatusCode)throw new IOException("VERIFY_HTTP");return await Bounded(res).ConfigureAwait(false);}}
 }
 public void Dispose(){client.Dispose();}
}
public sealed class Worker : IDisposable {
 public Settings Config; public readonly Store Store; public volatile bool Enabled; public bool Manual; public volatile bool StopRequested; public volatile bool Retired; public string ProviderAccount=""; bool startupCheck; DateTime providerChecked=DateTime.MinValue; public string ObservedIp=""; public string LastCode="PAUSED";
 // Read the exact JSON number, not a coerced bool/string or underflow-rounded zero.
 // Xml reader is part of the built-in .NET Framework. Only a unique top-level numeric member qualifies.
 bool RechargeKnown,RechargeEnabled;
 string BillingReview {get{return !RechargeKnown?"AUTO_RECHARGE_UNKNOWN_REVIEW":RechargeEnabled?"AUTO_RECHARGE_ON_REVIEW":"";}}
 void ReadRecharge(string body){RechargeKnown=false;RechargeEnabled=false;try{
  using(var r=System.Runtime.Serialization.Json.JsonReaderWriterFactory.CreateJsonReader(Encoding.UTF8.GetBytes(body),System.Xml.XmlDictionaryReaderQuotas.Max)){
   r.MoveToContent();r.ReadStartElement();string value=null;bool found=false;
   while(r.MoveToContent()==System.Xml.XmlNodeType.Element){if(r.LocalName!="autoRecharge"){r.Skip();continue;}if(found||r.GetAttribute("type")!="number")return;found=true;value=r.ReadElementContentAsString();}
   if(value==null)return;
   if(System.Text.RegularExpressions.Regex.IsMatch(value,@"\A-?0(?:\.0+)?(?:[eE][+-]?[0-9]+)?\z")){RechargeKnown=true;return;}
   // A valid nonzero number below one is not a documented state: review rather than guessing.
   decimal n;if(Decimal.TryParse(value,NumberStyles.Float,CultureInfo.InvariantCulture,out n)&&n>=1){RechargeKnown=true;RechargeEnabled=true;}
  }
 }catch(System.Xml.XmlException){/* Unsupported billing metadata never disables manual readiness. */}}
 public bool BalanceVerified; public decimal Balance; public decimal Point;
 public readonly HashSet<string> Verified=new HashSet<string>(); public readonly SemaphoreSlim Gate=new SemaphoreSlim(1,1);
 readonly Wire wire; readonly bool test; DateTime ipChecked=DateTime.MinValue;
 public Worker(Settings config,Store store,Wire transport,bool testing){Config=config;Store=store;wire=transport;test=testing;Enabled=false;startupCheck=config.automatic_opt_in;}
 public bool Ready { get{return Config.public_ip!=""&&ObservedIp==Config.public_ip&&DateTime.UtcNow-ipChecked<TimeSpan.FromSeconds(40)&&Verified.Count>0&&BalanceVerified&&Config.api_key!=""&&Config.api_secret!="";} }
 public bool AutoVerified { get{return BillingReview==""&&Ready&&DateTime.UtcNow-providerChecked<TimeSpan.FromMinutes(5)&&Security.AccountId(ProviderAccount)&&ProviderAccount==Config.expected_provider_account_id&&Config.clinics.Values.Any(c=>Verified.Contains(c.clinic));} }
 public bool AutoLive(ClinicConfig c){return Enabled&&!StopRequested&&Config.automatic_opt_in&&AutoVerified&&Verified.Contains(c.clinic);}
 // Must run under Gate. Clearing opt-in never changes keys, device identity or journals.
 public void Pause(){Enabled=false;Manual=false;startupCheck=false;if(Config.automatic_opt_in){Config.automatic_opt_in=false;try{Store.Save("config.dat",Config);}catch{Config.automatic_opt_in=true;LastCode="OPT_OUT_SAVE_FAILED";throw;}}LastCode="PAUSED";}
 public void ExpectedAccount(string value){Pause();if(!Security.AccountId(value))throw new InvalidDataException();Config.expected_provider_account_id=value;Store.Save("config.dat",Config);}
 public async Task EnableAutomatic(){bool keepManual=Manual&&Enabled&&!StopRequested;Pause();if(!Security.AccountId(Config.expected_provider_account_id)||!Security.PublicIp(Config.public_ip))throw new InvalidDataException("AUTO_BINDING_REQUIRED");await Verify().ConfigureAwait(false);if(!AutoVerified){if(BalanceVerified&&BillingReview!=""){LastCode=BillingReview;Enabled=Manual=keepManual&&Ready&&!StopRequested;}throw new InvalidDataException("AUTO_VERIFICATION_FAILED");}Config.automatic_opt_in=true;try{Store.Save("config.dat",Config);}catch{Config.automatic_opt_in=false;throw;}Enabled=true;LastCode="AUTO_VERIFIED";}
 public async Task CheckPublicIp() {
  Enabled=false;string ip=Json.Str(Json.Map(await wire.VerifyGet("ip").ConfigureAwait(false)),"ip");IPAddress parsed;
  if(!Security.PublicIp(ip)||!IPAddress.TryParse(ip,out parsed)||parsed.AddressFamily!=AddressFamily.InterNetwork){LastCode="PUBLIC_IPV4_INVALID";throw new InvalidDataException("PUBLIC_IPV4_INVALID");}
  ObservedIp=ip;ipChecked=DateTime.UtcNow;
  if(Config.public_ip==""){Config.public_ip=ip;Store.Save("config.dat",Config);}
  if(Config.public_ip!=ip){Verified.Clear();BalanceVerified=false;RechargeKnown=RechargeEnabled=false;LastCode="PUBLIC_IP_CHANGED_REENROLL_REQUIRED";return;}
  LastCode="NATIVE_IPV4_VERIFIED_PAUSED";
 }
 public async Task Verify() {
  Enabled=false;BalanceVerified=false;RechargeKnown=RechargeEnabled=false;Verified.Clear();ProviderAccount="";providerChecked=DateTime.MinValue;await CheckPublicIp().ConfigureAwait(false);
  if(Config.public_ip!=ObservedIp)return;
  if(Config.api_key==""||Config.api_secret==""){LastCode="IP_VERIFIED_PROVIDER_KEYS_REQUIRED";return;}
  var m=Json.Map(await wire.VerifyGet("senders").ConfigureAwait(false)); object raw;string acct=Json.Str(m,"accountId");ProviderAccount=Security.AccountId(acct)?acct:"";
  if(m.TryGetValue("senderIds",out raw)){var list=raw as System.Collections.IEnumerable;if(list!=null)foreach(object x in list){var row=x as Dictionary<string,object>; if(row!=null&&Json.Str(row,"status")=="ACTIVE"&&Security.Phone(Json.Str(row,"phoneNumber")))Verified.Add(Json.Str(row,"phoneNumber"));}}
  string cashBody=await wire.VerifyGet("balance").ConfigureAwait(false);var cash=Json.Map(cashBody);object b,p;if(!cash.TryGetValue("balance",out b)||!cash.TryGetValue("point",out p)||!Decimal.TryParse(Convert.ToString(b,CultureInfo.InvariantCulture),NumberStyles.Number,CultureInfo.InvariantCulture,out Balance)||!Decimal.TryParse(Convert.ToString(p,CultureInfo.InvariantCulture),NumberStyles.Number,CultureInfo.InvariantCulture,out Point)||Balance<0||Point<0)throw new InvalidDataException("BALANCE_SCHEMA");ReadRecharge(cashBody);BalanceVerified=true;providerChecked=DateTime.UtcNow;
  LastCode=Verified.Count==0?"NO_PROVIDER_VERIFIED_SENDERS":BillingReview!=""?BillingReview:"VERIFIED_PAUSED";
 }
 public void SyntheticReady(string ip,IEnumerable<string> numbers){if(!test)throw new InvalidOperationException();Config.public_ip=ip;ObservedIp=ip;ipChecked=DateTime.UtcNow;BalanceVerified=true;foreach(string n in numbers)Verified.Add(n);Enabled=true;Manual=true;}
 public object SenderStatus(ClinicConfig c){return new {automation_version=2,automatic_enabled=AutoLive(c),manual_ready=Enabled&&!StopRequested&&Ready&&Manual,mobile=new {from=c.mobile,verified=Verified.Contains(c.mobile)&&Security.Phone(c.mobile)},clinic=new {from=c.clinic,verified=Verified.Contains(c.clinic)&&Security.Phone(c.clinic)}};}
 public bool Valid(Job j,string clinic){Guid a,b;DateTimeOffset until;ClinicConfig c;return j!=null&&Config.clinics.TryGetValue(clinic,out c)&&(!j.automatic?String.IsNullOrEmpty(j.automation_kind):(AutoLive(c)&&Security.AutoRecipient(j.to_phone)&&j.sender_kind=="clinic"&&(j.automation_kind=="confirmation"||j.automation_kind=="reminder")))&&j.clinic==clinic&&Guid.TryParse(j.id,out a)&&Guid.TryParse(j.lease_id,out b)&&(j.sender_kind=="mobile"||j.sender_kind=="clinic")&&j.from_phone==(j.sender_kind=="mobile"?c.mobile:c.clinic)&&Security.Phone(j.from_phone)&&Verified.Contains(j.from_phone)&&Security.Phone(j.to_phone)&&!String.IsNullOrWhiteSpace(j.text)&&j.text.Length<=2000&&(j.sms_type=="SMS"||j.sms_type=="LMS")&&DateTimeOffset.TryParse(j.not_after,CultureInfo.InvariantCulture,DateTimeStyles.RoundtripKind,out until)&&until>DateTimeOffset.UtcNow;}
 public async Task Replay(){foreach(var r in Store.Receipts()){ClinicConfig c;if(!Config.clinics.TryGetValue(r.clinic,out c))throw new InvalidDataException("RECEIPT_CLINIC");var ack=await wire.Rpc<Dictionary<string,object>>("sms_relay_finish",new {p_token=c.token,p_device_id=Config.device_id,p_id=r.id,p_lease_id=r.lease_id,p_outcome=r.outcome,p_message_id=r.message_id,p_error_code=r.error_code}).ConfigureAwait(false);string state=Json.Str(ack,"state");if(state=="accepted"||state=="failed"||state=="unknown"){Store.Ack(r);LastCode="RECEIPT_ACK";}else throw new IOException("RECEIPT_NOT_ACKNOWLEDGED");}}
 static bool SameEnvelope(Job a,Job b){return b!=null&&a.id==b.id&&a.lease_id==b.lease_id&&a.clinic==b.clinic&&a.automatic==b.automatic&&a.automation_kind==b.automation_kind&&a.sender_kind==b.sender_kind&&a.from_phone==b.from_phone&&a.to_phone==b.to_phone&&a.text==b.text&&a.sms_type==b.sms_type&&a.not_after==b.not_after;}
 public async Task Tick(){await Gate.WaitAsync().ConfigureAwait(false);try {
  if(Retired)return;
  if(!StopRequested&&Config.automatic_opt_in&&(startupCheck||(Enabled&&DateTime.UtcNow-providerChecked>TimeSpan.FromMinutes(4)))){bool keepManual=Manual&&Enabled&&!StopRequested;startupCheck=false;if(Security.AccountId(Config.expected_provider_account_id)&&Security.PublicIp(Config.public_ip)){await Verify().ConfigureAwait(false);Enabled=AutoVerified&&!StopRequested;}if(!Enabled){Pause();if(BalanceVerified&&BillingReview!=""){LastCode=BillingReview;Enabled=Manual=keepManual&&Ready&&!StopRequested;}else LastCode="AUTO_REVERIFY_FAILED_PAUSED";}else LastCode="AUTO_VERIFIED";}
  await Replay().ConfigureAwait(false);
  if(Enabled&&DateTime.UtcNow-ipChecked>TimeSpan.FromSeconds(20)){string ip=Json.Str(Json.Map(await wire.VerifyGet("ip").ConfigureAwait(false)),"ip");ObservedIp=ip;ipChecked=DateTime.UtcNow;if(ip!=Config.public_ip||!Security.PublicIp(ip)){Pause();LastCode="PUBLIC_IP_CHANGED_REENROLL_REQUIRED";}}
  foreach(var entry in Config.clinics){var c=entry.Value;bool live=Enabled&&!StopRequested&&Ready;var hb=await wire.Rpc<Dictionary<string,object>>("sms_relay_heartbeat",new {p_token=c.token,p_device_id=Config.device_id,p_public_ip=ObservedIp,p_enabled=live&&Manual,p_sender_status=SenderStatus(c)}).ConfigureAwait(false);
   bool manual=Manual&&Json.Bool(hb,"manual_enabled"),auto=AutoLive(c)&&Json.Bool(hb,"automatic_enabled");
   if(!live||StopRequested||!Json.Bool(hb,"ok")||(!manual&&!auto)||Json.Str(hb,"clinic")!=entry.Key)continue;
   Job j=await wire.Rpc<Job>("sms_relay_claim",new {p_token=c.token,p_device_id=Config.device_id,p_automation_version=2}).ConfigureAwait(false);if(j==null)continue;if(StopRequested||!(j.automatic?auto:manual)||!Valid(j,entry.Key)){LastCode="CLAIM_INVALID";continue;}
   Job begun=await wire.Rpc<Job>("sms_relay_begin",new {p_token=c.token,p_device_id=Config.device_id,p_id=j.id,p_lease_id=j.lease_id,p_automation_version=2}).ConfigureAwait(false);
   if(StopRequested||!SameEnvelope(j,begun)||!Valid(begun,entry.Key)||!Enabled||!Ready){LastCode="BEGIN_DENIED_OR_PAUSED";continue;}
   var r=new Receipt{id=begun.id,lease_id=begun.lease_id,clinic=entry.Key,outcome="unknown",message_id="",error_code="INTERRUPTED_SEND"};Store.Journal(r);
   var result=(StopRequested||!Enabled||!Ready||!Valid(begun,entry.Key))?new Result{outcome="failed",message_id="",code="STOPPED_BEFORE_PROVIDER"}:await wire.Send(begun).ConfigureAwait(false);r.outcome=result.outcome;r.message_id=result.message_id;r.error_code=result.code;Store.Journal(r);LastCode=result.code;await Replay().ConfigureAwait(false);
  }
 }catch{try{Pause();LastCode="PAUSED_TRANSPORT_OR_JOURNAL_ERROR";}catch{LastCode="OPT_OUT_SAVE_FAILED";}}finally{Gate.Release();}}
 public object Status(){return new {paused=!Enabled||StopRequested,automation_version=2,automatic_opt_in=Config.automatic_opt_in,manual_ready=Enabled&&!StopRequested&&Manual&&Ready,provider_account_id=ProviderAccount,expected_provider_account_id=Config.expected_provider_account_id,ready=Ready,public_ip=ObservedIp,enrolled_public_ip=Config.public_ip,device_id=Config.device_id,last_code=LastCode,provider_balance_verified=BalanceVerified,auto_recharge_known=RechargeKnown,auto_recharge_enabled=RechargeEnabled,balance=Balance,point=Point,credentials_configured=Config.api_key!=""&&Config.api_secret!="",token_hashes=Config.clinics.ToDictionary(x=>x.Key,x=>Security.Hash(x.Value.token)),senders=Config.clinics.ToDictionary(x=>x.Key,x=>SenderStatus(x.Value)),pending_receipts=Store.Receipts().Count};}
 public void Dispose(){wire.Dispose();Gate.Dispose();}
}
public sealed class LocalWeb : IDisposable {
 public const int Port=38645; public readonly string Origin; readonly SemaphoreSlim slots=new SemaphoreSlim(4,4); readonly TcpListener listener; readonly string nonce=Security.RandomToken(); readonly Func<Worker> worker; readonly Action<Settings> replace; volatile bool running=true;
 public LocalWeb(Func<Worker> get,Action<Settings> set,bool synthetic=false){worker=get;replace=set;listener=new TcpListener(IPAddress.Loopback,synthetic?0:Port);listener.ExclusiveAddressUse=true;listener.Start(8);Origin="http://127.0.0.1:"+((IPEndPoint)listener.LocalEndpoint).Port;Task.Run((Func<Task>)Loop);}
 async Task Loop(){while(running){try{var c=await listener.AcceptTcpClientAsync().ConfigureAwait(false);if(!slots.Wait(0)){c.Close();continue;}Task.Run(async()=>{try{await Handle(c).ConfigureAwait(false);}finally{slots.Release();}});}catch{if(running)Thread.Sleep(100);}}}
 async Task Handle(TcpClient client){using(client){client.ReceiveTimeout=4000;client.SendTimeout=4000;try{using(var stream=client.GetStream()){var bytes=new List<byte>();int value;while(bytes.Count<16384&&(value=stream.ReadByte())>=0){bytes.Add((byte)value);int n=bytes.Count;if(n>=4&&bytes[n-4]==13&&bytes[n-3]==10&&bytes[n-2]==13&&bytes[n-1]==10)break;}string head=Encoding.ASCII.GetString(bytes.ToArray());if(!head.EndsWith("\r\n\r\n")){Reply(stream,400,"{}");return;}string[] lines=head.Split(new[]{"\r\n"},StringSplitOptions.None);string[] first=lines[0].Split(' ');var headers=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);for(int i=1;i<lines.Length;i++){int x=lines[i].IndexOf(':');if(x>0){string k=lines[i].Substring(0,x);if(headers.ContainsKey(k)){Reply(stream,400,"{}");return;}headers[k]=lines[i].Substring(x+1).Trim();}}
 string host; if(first.Length!=3||!headers.TryGetValue("Host",out host)||"http://"+host!=Origin||headers.ContainsKey("Transfer-Encoding")){Reply(stream,403,"{}");return;}
 string method=first[0],route=first[1]; if(method=="GET"&&route=="/"){Reply(stream,200,Html(),true);return;}if(method=="GET"&&route=="/status"){Worker status=worker();await status.Gate.WaitAsync().ConfigureAwait(false);try{Reply(stream,200,Json.Write(status.Status()));}finally{status.Gate.Release();}return;}
 string origin,csrf,type;int length;string len;
 if(method!="POST"||!headers.TryGetValue("Origin",out origin)||origin!=Origin||!headers.TryGetValue("X-CSRF-Token",out csrf)||!Security.FixedEquals(csrf,nonce)||!headers.TryGetValue("Content-Type",out type)||type!="application/json"||!headers.TryGetValue("Content-Length",out len)||!Int32.TryParse(len,out length)||length<2||length>32768){Reply(stream,403,"{}");return;}
 byte[] body=new byte[length];int total=0,nread;while(total<length&&(nread=stream.Read(body,total,length-total))>0)total+=nread;if(total!=length){Reply(stream,400,"{}");return;}var data=Json.Map(Encoding.UTF8.GetString(body));Worker w=worker();if(route=="/pause")w.StopRequested=true;await w.Gate.WaitAsync().ConfigureAwait(false);try{
 if(w.Retired)throw new InvalidOperationException();
 if(route=="/pause"){w.Pause();}
 else if(route=="/account"){w.ExpectedAccount(Json.Str(data,"expected_provider_account_id"));}
 else if(route=="/automatic"){if(!Json.Bool(data,"opt_in"))throw new InvalidDataException();w.StopRequested=false;await w.EnableAutomatic().ConfigureAwait(false);}
 else if(route=="/resume"){if(!w.Ready)throw new InvalidOperationException();w.StopRequested=false;w.Manual=true;w.Enabled=true;w.LastCode="MANUALLY_ENABLED";}
 else if(route=="/check-ip"){w.Pause();await w.CheckPublicIp().ConfigureAwait(false);}
 else if(route=="/verify"){w.Pause();await w.Verify().ConfigureAwait(false);}
 else if(route=="/configure"){w.Pause();var c=Json.Read<Settings>(Json.Write(w.Config));string url=Json.Str(data,"supabase_url").Trim();if(!Security.ProductionCloud(url))throw new InvalidOperationException();c.supabase_url=url;string key=Json.Str(data,"api_key"),secret=Json.Str(data,"api_secret"),anon=Json.Str(data,"anon_key");if(key!="")c.api_key=key;if(secret!="")c.api_secret=secret;if(anon!=""){if(!Security.AnonKey(anon))throw new InvalidOperationException();c.anon_key=anon;}foreach(string clinic in new[]{"S","N"}){string mobile=Json.Str(data,clinic+"_mobile"),phone=Json.Str(data,clinic+"_clinic");if(mobile!=""&&!Security.Phone(mobile)||phone!=""&&!Security.Phone(phone))throw new InvalidOperationException();c.clinics[clinic].mobile=mobile;c.clinics[clinic].clinic=phone;}w.Store.Save("config.dat",c);replace(c);}
 else {Reply(stream,404,"{}");return;}
 Reply(stream,200,Json.Write(new {ok=true}));}finally{w.Gate.Release();}
 } }catch{try{Reply(client.GetStream(),400,Json.Write(new {ok=false,code="REQUEST_FAILED"}));}catch{}}}}
 static void Reply(Stream s,int code,string body,bool html=false){byte[] b=Encoding.UTF8.GetBytes(body);string h="HTTP/1.1 "+code+" Result\r\nContent-Type: "+(html?"text/html; charset=utf-8":"application/json")+"\r\nContent-Length: "+b.Length+"\r\nConnection: close\r\nCache-Control: no-store\r\nX-Frame-Options: DENY\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'none'; script-src 'nonce-"+(html?currentNonce:"")+"'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'\r\n\r\n";byte[] hb=Encoding.ASCII.GetBytes(h);s.Write(hb,0,hb.Length);s.Write(b,0,b.Length);}
 [ThreadStatic] static string currentNonce;
 string Html(){currentNonce=nonce;return @"<!doctype html><html><meta charset='utf-8'><title>Dadam SMS Relay</title><style>body{font:16px sans-serif;max-width:780px;margin:32px auto}input{display:block;width:95%;margin:8px 0}button{margin:8px}pre{white-space:pre-wrap}</style><h1>Dadam SMS Relay</h1><p>v2: 기존 설치는 키/번호를 다시 입력하지 마세요. 아래 사업자 계정 ID만 별도로 저장할 수 있습니다. 계정 저장과 GET 검증은 발송하지 않습니다. 수동 발송은 재시작 시 꺼집니다. 자동 발송을 명시적으로 허용한 경우만 재시작 시 다시 검증합니다.</p><form id='config' autocomplete='off'><input name='supabase_url' placeholder='https://project.supabase.co/'><input type='password' name='anon_key' placeholder='Supabase public publishable / anon key (blank retains)' autocomplete='new-password'><input type='password' name='api_key' placeholder='Solapi API key (blank retains)' autocomplete='new-password'><input type='password' name='api_secret' placeholder='Solapi API secret (blank retains)' autocomplete='new-password'><input name='S_mobile' placeholder='S mobile sender, digits'><input name='S_clinic' placeholder='S clinic sender, digits'><input name='N_mobile' placeholder='N mobile sender, digits'><input name='N_clinic' placeholder='N clinic sender, digits'></form><button id='save'>Save privately, remain paused</button><button id='check-ip'>공인 IPv4 먼저 확인 (API 키 불필요, IP GET만)</button><button id='verify'>Verify IP and provider senders (GET only)</button><hr><label>허용할 발송 사업자 계정 ID (숫자 14자리)<input id='acct' inputmode='numeric' maxlength='14'></label><button id='account'>계정 ID만 저장 (기존 키/번호 보존, 자동 해제)</button><button id='automatic'>예약 자동 발송 허용 (다시 로그인해도 유지)</button><button id='pause'>Pause: 모두 정지 · 자동 허용 해제</button><button id='resume'>Explicitly resume manual dispatch</button><pre id='status'></pre><script nonce='"+nonce+@"'>const nonce='"+nonce+@"';async function refresh(){let r=await fetch('/status',{cache:'no-store'});document.getElementById('status').textContent=JSON.stringify(await r.json(),null,2)}async function post(route,data){let r=await fetch('/'+route,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':nonce},body:JSON.stringify(data||{})});if(!r.ok)alert('Request failed. Relay remains fail-closed.');await refresh()}document.getElementById('save').onclick=async()=>{let d={};new FormData(document.getElementById('config')).forEach((v,k)=>d[k]=v);await post('configure',d);document.getElementById('config').reset()};document.getElementById('account').onclick=()=>post('account',{expected_provider_account_id:document.getElementById('acct').value});document.getElementById('automatic').onclick=()=>{if(confirm('등록 IP·사업자 계정·병원 발신번호를 검증하고 클라우드에서 승인한 예약 자동 문자를 발송하도록 허용할까요?'))post('automatic',{opt_in:true})};for(let k of ['check-ip','verify','pause','resume'])document.getElementById(k).onclick=()=>post(k);refresh();setInterval(refresh,5000);</script></html>";}
 public void Dispose(){running=false;listener.Stop();}
}
public sealed class Tray : ApplicationContext {
 readonly NotifyIcon icon; readonly Store store; volatile Worker worker; LocalWeb web; readonly System.Windows.Forms.Timer timer; bool busy;
 public Tray(Store s,Settings cfg){store=s;MakeWorker(cfg);var menu=new ContextMenuStrip();menu.Items.Add("Local setup",null,(a,b)=>Process.Start("http://127.0.0.1:38645/"));menu.Items.Add("Pause",null,async(a,b)=>{var w=worker;w.StopRequested=true;await w.Gate.WaitAsync();try{if(!w.Retired)w.Pause();}catch{MessageBox.Show("Pause could not be saved. Do not restart until resolved.");}finally{w.Gate.Release();}});menu.Items.Add("Exit",null,(a,b)=>ExitThread());icon=new NotifyIcon{Icon=System.Drawing.SystemIcons.Application,Text="Dadam SMS Relay: PAUSED",Visible=true,ContextMenuStrip=menu};web=new LocalWeb(()=>worker,c=>MakeWorker(c));timer=new System.Windows.Forms.Timer{Interval=10000};timer.Tick+=async(a,b)=>{if(busy)return;busy=true;try{await worker.Tick();icon.Text=worker.Enabled?"Dadam SMS Relay: enabled":"Dadam SMS Relay: PAUSED";}finally{busy=false;}};timer.Start();Process.Start("http://127.0.0.1:38645/");}
 void MakeWorker(Settings c){if(worker!=null){worker.Retired=true;worker.Enabled=false;}worker=new Worker(c,store,new Wire(c,false,c.supabase_url.TrimEnd('/')+"/rest/v1/rpc/",Wire.Vendor),false);}
 protected override void ExitThreadCore(){timer.Stop();worker.Enabled=false;web.Dispose();icon.Visible=false;icon.Dispose();base.ExitThreadCore();}
}
public static class Program {
 static string Owned {get{return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"DadamSmsRelay");}}
 static string Startup {get{return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Startup),"DadamSmsRelay-Owned.lnk");}}
 static object Shortcut(string path){Type type=Type.GetTypeFromProgID("WScript.Shell");object shell=Activator.CreateInstance(type);return type.InvokeMember("CreateShortcut",BindingFlags.InvokeMethod,null,shell,new object[]{path});}
 static void SetProperty(object o,string name,object value){o.GetType().InvokeMember(name,BindingFlags.SetProperty,null,o,new[]{value});}
 static string GetProperty(object o,string name){return Convert.ToString(o.GetType().InvokeMember(name,BindingFlags.GetProperty,null,o,null),CultureInfo.InvariantCulture);}
 static void Install(){Security.RequireHost();if(File.Exists(Startup))throw new InvalidOperationException("Startup entry already exists; refuse overwrite.");if(Directory.Exists(Owned)&&Directory.GetFileSystemEntries(Owned).Length!=0)throw new InvalidOperationException("Owned directory is not empty; refuse overwrite.");var store=new Store(Owned);string target=Path.Combine(Owned,"DadamSmsRelay.exe");File.Copy(Application.ExecutablePath,target,false);File.WriteAllText(Path.Combine(Owned,"owner.txt"),"DadamSmsRelay-v1");string bootstrap=Path.Combine(Path.GetDirectoryName(Application.ExecutablePath),"bootstrap.public.json");if(File.Exists(bootstrap)){var values=Json.Map(File.ReadAllText(bootstrap));if(values.Count!=2||!Security.ProductionCloud(Json.Str(values,"supabase_url"))||!Security.AnonKey(Json.Str(values,"anon_key")))throw new InvalidOperationException("Invalid public bootstrap; only Supabase URL and public publishable / anon key accepted.");File.Copy(bootstrap,Path.Combine(Owned,"bootstrap.public.json"),false);}object shortcut=Shortcut(Startup);SetProperty(shortcut,"TargetPath",target);SetProperty(shortcut,"WorkingDirectory",Owned);SetProperty(shortcut,"Description","DadamSmsRelay-v1 per-user owner");shortcut.GetType().InvokeMember("Save",BindingFlags.InvokeMethod,null,shortcut,null);Process.Start(target,"--setup");}
 static void Uninstall(){Security.RequireHost();string marker=Path.Combine(Owned,"owner.txt");if(!File.Exists(marker)||File.ReadAllText(marker)!="DadamSmsRelay-v1")throw new InvalidOperationException("No owned installation.");if(File.Exists(Startup)){object s=Shortcut(Startup);if(!String.Equals(GetProperty(s,"TargetPath"),Path.Combine(Owned,"DadamSmsRelay.exe"),StringComparison.OrdinalIgnoreCase)||GetProperty(s,"Description")!="DadamSmsRelay-v1 per-user owner")throw new InvalidOperationException("Startup ownership mismatch.");File.Delete(Startup);}if(Directory.Exists(Path.Combine(Owned,"receipts"))&&Directory.GetFiles(Path.Combine(Owned,"receipts")).Length>0)throw new InvalidOperationException("Pending receipts retained. Acknowledge them before removing private config.");foreach(string name in new[]{"config.dat","config.dat.new","bootstrap.public.json","owner.txt","DadamSmsRelay.exe"}){string f=Path.Combine(Owned,name);if(File.Exists(f))File.Delete(f);}string rd=Path.Combine(Owned,"receipts");if(Directory.Exists(rd)&&Directory.GetFileSystemEntries(rd).Length==0)Directory.Delete(rd);if(Directory.GetFileSystemEntries(Owned).Length==0)Directory.Delete(Owned);}
 [STAThread] public static int Main(string[] args){try{ServicePointManager.SecurityProtocol=SecurityProtocolType.Tls12;if(args.Length>0&&args[0]=="--self-test")return SelfTests.Run(args.Length>1?args[1]:Path.Combine(Path.GetDirectoryName(Application.ExecutablePath),"selftest-work"));if(args.Length>0&&args[0]=="--install"){Install();return 0;}if(args.Length>0&&args[0]=="--uninstall"){Uninstall();return 0;}Security.RequireHost();if(!String.Equals(Application.ExecutablePath,Path.Combine(Owned,"DadamSmsRelay.exe"),StringComparison.OrdinalIgnoreCase)||!File.Exists(Path.Combine(Owned,"owner.txt"))||File.ReadAllText(Path.Combine(Owned,"owner.txt"))!="DadamSmsRelay-v1")throw new InvalidOperationException("Run DadamSmsRelaySetup.exe yourself first. Uninstalled executable cannot create host configuration.");bool fresh;using(var mutex=new Mutex(true,@"Local\DadamSmsRelay-v1-"+Security.Hash(WindowsIdentity.GetCurrent().User.Value).Substring(0,16),out fresh)){if(!fresh)return 3;var store=new Store(Owned);Settings cfg;if(File.Exists(Path.Combine(Owned,"config.dat")))cfg=store.Read<Settings>("config.dat");else{cfg=new Settings{ supabase_url="https://unconfigured.supabase.co/" };foreach(string c in new[]{"S","N"})cfg.clinics[c]=new ClinicConfig{token=Security.RandomToken()};string boot=Path.Combine(Owned,"bootstrap.public.json");if(File.Exists(boot)){var values=Json.Map(File.ReadAllText(boot));if(values.Count!=2||!Security.ProductionCloud(Json.Str(values,"supabase_url"))||!Security.AnonKey(Json.Str(values,"anon_key")))throw new InvalidOperationException("Invalid bootstrap");cfg.supabase_url=Json.Str(values,"supabase_url");cfg.anon_key=Json.Str(values,"anon_key");}store.Save("config.dat",cfg);if(File.Exists(boot))File.Delete(boot);}Application.EnableVisualStyles();Application.SetCompatibleTextRenderingDefault(false);Application.Run(new Tray(store,cfg));return 0;}}catch(Exception ex){if(args.Length>0&&args[0]=="--self-test"){File.WriteAllText(Path.Combine(Path.GetDirectoryName(Application.ExecutablePath),"selftest-failure.txt"),ex.GetType().Name+": "+ex.Message);return 1;}MessageBox.Show("Relay stopped safely. "+(ex is InvalidOperationException?ex.Message:ex.GetType().Name),"Dadam SMS Relay",MessageBoxButtons.OK,MessageBoxIcon.Warning);return 1;}}
}

}
