<?php
// Reference reads under the existing NC Google grant. Token never leaves this process.
define('OC_CONSOLE',1);
require '/var/www/html/lib/base.php';
$input=json_decode(file_get_contents('/tmp/brief-reference-selection.json'),true,512,JSON_THROW_ON_ERROR);
if(count($input['messages'])>10)throw new Exception('selection-limit');
$account=\OC::$server->get(\OCA\Mail\Service\AccountService::class)->findById($input['accountId']);
$account=\OC::$server->get(\OCA\Mail\Integration\GoogleIntegration::class)->refresh($account);
\OC::$server->get(\OCA\Mail\Service\AccountService::class)->update($account->getMailAccount());
$token=\OC::$server->get(\OCP\Security\ICrypto::class)->decrypt($account->getMailAccount()->getOauthAccessToken());
function getGoogle($path) {
 global $token;
 $c=curl_init('https://gmail.googleapis.com/gmail/v1/users/me/'.$path);
 curl_setopt_array($c,[CURLOPT_RETURNTRANSFER=>true,CURLOPT_TIMEOUT=>60,CURLOPT_HTTPHEADER=>['Authorization: Bearer '.$token,'Accept: application/json']]);
 $body=curl_exec($c);$status=curl_getinfo($c,CURLINFO_HTTP_CODE);curl_close($c);
 return ['status'=>$status,'data'=>json_decode($body?:'null',true)];
}
$result=[];
foreach($input['messages'] as $message) {
 $rfc=$message['rfc'];
 if(!is_string($rfc)||$rfc===''){$result[]=['ncId'=>$message['ncId'],'status'=>'missing-rfc-id'];continue;}
 $list=getGoogle('messages?'.http_build_query(['q'=>'rfc822msgid:'.trim($rfc,'<>'),'maxResults'=>2]));
 $matches=$list['data']['messages']??[];
 if($list['status']!==200||count($matches)!==1){$result[]=['ncId'=>$message['ncId'],'status'=>'unmatchable','httpStatus'=>$list['status'],'matches'=>count($matches)];continue;}
 $id=$matches[0]['id'];if(!preg_match('/^[a-zA-Z0-9_-]+$/',$id))throw new Exception('provider-id');
 $full=getGoogle('messages/'.$id.'?format=full');
 $raw=getGoogle('messages/'.$id.'?format=raw');
 $ncId=(int)$message['ncId'];
 $c=curl_init('http://127.0.0.1/ocs/v2.php/apps/mail/message/'.$ncId.'/raw?format=json');
 curl_setopt_array($c,[CURLOPT_RETURNTRANSFER=>true,CURLOPT_TIMEOUT=>60,CURLOPT_USERPWD=>'probe:'.getenv('NEXTCLOUD_ADMIN_PASSWORD'),CURLOPT_HTTPHEADER=>['OCS-APIRequest: true','Accept: application/json']]);
 $ncWire=curl_exec($c);$ncStatus=curl_getinfo($c,CURLINFO_HTTP_CODE);curl_close($c);
 $ncRaw=json_decode($ncWire?:'null',true)['ocs']['data']??null;
 $googleRaw=isset($raw['data']['raw'])?base64_decode(strtr($raw['data']['raw'],'-_','+/'),true):false;
 $comparable=$raw['status']===200&&$ncStatus===200&&is_string($ncRaw)&&is_string($googleRaw);
 $result[]=['ncId'=>$message['ncId'],'status'=>$full['status']===200?'matched':'unavailable','httpStatus'=>$full['status'],'resource'=>$full['data'],
   'rawBytesComparable'=>$comparable,'rawBytesEqual'=>$comparable?hash_equals(hash('sha256',$ncRaw),hash('sha256',$googleRaw)):null,
   'rawBytesEqualAfterCRLF'=>$comparable?str_replace("\r\n","\n",$ncRaw)===str_replace("\r\n","\n",$googleRaw):null,
   'googleRaw'=>$raw['data']['raw']??null,'ncRaw'=>$ncRaw];
}
file_put_contents('/tmp/brief-reference-private.json',json_encode($result,JSON_THROW_ON_ERROR));chmod('/tmp/brief-reference-private.json',0600);
echo json_encode(['completed'=>true,'selected'=>count($result)]);
