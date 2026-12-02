"""Official API adapters; no browser automation or third-party publishing service."""
import json, re, time, math, subprocess, shutil, urllib.request as ur, urllib.parse as up, urllib.error as ue
from pathlib import Path

class NoRedirect(ur.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs): return None

opener=ur.build_opener(NoRedirect())

def call(url, method='GET', token='', form=None, payload=None, headers=None, body=None):
    h=dict(headers or {})
    if token: h['Authorization']='Bearer '+token
    if form is not None: body=up.urlencode(form).encode(); h['Content-Type']='application/x-www-form-urlencoded'
    if payload is not None: body=json.dumps(payload).encode(); h['Content-Type']='application/json'
    try:
        with opener.open(ur.Request(url,data=body,headers=h,method=method),timeout=180) as r:
            raw=r.read()
            if method=='PUT' and r.status in (201,206): return {},r.status
            result=json.loads(raw) if raw else {}
            return result,r.status
    except ue.HTTPError as e:
        # Do not persist provider error bodies; they can include credentials/URLs.
        code=''
        if up.urlsplit(url).hostname=='open.tiktokapis.com':
            try: code=re.sub(r'[^a-zA-Z0-9_ -]','',str(json.loads(e.read(65536)).get('error',{}).get('code','')))[:100]
            except Exception: pass
        raise ValueError(f'Provider HTTP {e.code} {code}. Check token, permission, quota and media requirements.') from None
    except ue.URLError:
        raise ValueError('Provider network error. Check remote status before retrying.') from None

def graph(cfg, endpoint, form=None, fields=None):
    url='https://graph.facebook.com/'+cfg['version']+'/'+endpoint
    if fields: url+='?'+up.urlencode({'fields':fields})
    data,_=call(url,'POST' if form is not None else 'GET',token=cfg['token'],form=form)
    if 'error' in data: raise ValueError('Meta rejected request. Check permissions and account.')
    return data

def tt(cfg, endpoint, payload):
    data,_=call('https://open.tiktokapis.com/v2/'+endpoint,'POST',token=cfg['token'],payload=payload)
    err=data.get('error',{}); code=err.get('code','unknown')
    if code!='ok': raise ValueError('TikTok API: '+re.sub(r'[^a-zA-Z0-9_ -]','',str(code))[:100])
    return data.get('data',{})

def upload_url(url,host):
    p=up.urlsplit(url)
    if p.scheme!='https' or p.hostname!=host or p.username or p.password or p.port not in (None,443): raise ValueError('Unexpected provider upload host.')
    return url

def valid_id(value):
    if not re.fullmatch(r'[A-Za-z0-9_.~:-]{1,150}',str(value)): raise ValueError('Invalid remote identifier.')
    return str(value)

def validate(platform, cfg):
    token=str(cfg.get('token','')).strip()
    if not token or len(token)>8192 or any(c.isspace() for c in token): raise ValueError('Enter a valid OAuth access token.')
    if platform=='tiktok':
        # User info requires user.info.basic; video.upload must also be granted separately.
        data,_=call('https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name',token=token)
        if data.get('error',{}).get('code')!='ok': raise ValueError('TikTok token verification failed; grant user.info.basic.')
        user=data.get('data',{}).get('user',{})
        return {'token':token,'account_id':valid_id(user['open_id']),'label':user.get('display_name','TikTok account')}
    version=str(cfg.get('version','v27.0'))
    if not re.fullmatch(r'v\d{2}\.\d',version): raise ValueError('Enter Graph API version, e.g. v27.0.')
    account=str(cfg.get('account_id','')).strip()
    if not account.isdigit(): raise ValueError('Enter numeric Page or Instagram user ID.')
    out={'token':token,'version':version,'account_id':account}
    if platform=='facebook':
        profile=graph(out,'me',fields='id,name')
        if str(profile.get('id'))!=account: raise ValueError('Use a Page access token matching the Page ID, not a personal token.')
        out['label']=profile.get('name',account)
    else:
        profile=graph(out,account,fields='id,username')
        if str(profile.get('id'))!=account or not profile.get('username'): raise ValueError('Instagram professional account not accessible.')
        out['label']='@'+profile['username']
    return out

TT_PRIVACY={'PUBLIC_TO_EVERYONE','MUTUAL_FOLLOW_FRIENDS','FOLLOWER_OF_CREATOR','SELF_ONLY'}

def creator_info(cfg):
    data=tt(cfg,'post/publish/creator_info/query/',{})
    options=[x for x in data.get('privacy_level_options',[]) if x in TT_PRIVACY]
    if not options: raise ValueError('TikTok Direct Post unavailable: no permitted privacy options.')
    limit=data.get('max_video_post_duration_sec')
    if not isinstance(limit,(int,float)) or not math.isfinite(limit) or limit<=0: raise ValueError('TikTok did not return a valid duration limit.')
    return {'creator_username':str(data.get('creator_username','')),'creator_nickname':str(data.get('creator_nickname','')),'privacy_level_options':options,'max_video_post_duration_sec':limit,**{k:bool(data.get(k,True)) for k in ('comment_disabled','duet_disabled','stitch_disabled')}}

def video_duration(file):
    exe=shutil.which('ffprobe')
    if not exe: raise ValueError('FFprobe not found. Add FFmpeg to PATH, then restart PostForge.')
    try:
        r=subprocess.run([exe,'-v','error','-show_entries','format=duration:stream=codec_type','-of','json',str(file)],capture_output=True,text=True,timeout=30,check=True)
        d=json.loads(r.stdout); sec=float(d['format']['duration'])
        if not math.isfinite(sec) or sec<=0 or not any(x.get('codec_type')=='video' for x in d.get('streams',[])): raise ValueError()
        return sec
    except Exception: raise ValueError('Cannot verify video duration. Use a valid MP4 file.') from None

def direct_options(cfg,options,file,caption):
    if not isinstance(options,dict) or options.get('mode')!='direct': raise ValueError('Select TikTok Direct Post settings.')
    if options.get('consent') is not True: raise ValueError('Explicit TikTok publication and music consent required.')
    if options.get('account_id')!=cfg['account_id']: raise ValueError('TikTok account changed. Review the destination and confirm again.')
    if options.get('privacy_level') not in TT_PRIVACY: raise ValueError('Select TikTok privacy explicitly.')
    if len(caption.encode('utf-16-le'))//2>2200: raise ValueError('TikTok caption max 2200 UTF-16 units.')
    if options.get('brand_content_toggle') and options['privacy_level'] not in ('PUBLIC_TO_EVERYONE','MUTUAL_FOLLOW_FRIENDS'): raise ValueError('Paid partnership requires public or friends visibility.')
    if options.get('commercial_disclosure') and not (options.get('brand_content_toggle') or options.get('brand_organic_toggle')): raise ValueError('Choose a commercial disclosure type.')
    info=creator_info(cfg)
    if options['privacy_level'] not in info['privacy_level_options']: raise ValueError('Selected TikTok privacy no longer available. Review post.')
    if video_duration(file)>info['max_video_post_duration_sec']: raise ValueError('Video exceeds creator duration limit.')
    for name in ('comment','duet','stitch'):
        if options.get('allow_'+name) and info[name+'_disabled']: raise ValueError('TikTok '+name+' permission has changed. Review post.')
    return {'title':caption,'privacy_level':options['privacy_level'],**{'disable_'+n:not bool(options.get('allow_'+n)) for n in ('comment','duet','stitch')},'brand_content_toggle':bool(options.get('brand_content_toggle')),'brand_organic_toggle':bool(options.get('brand_organic_toggle')),'is_aigc':bool(options.get('is_aigc'))}

def raw_meta(url,cfg,file):
    size=file.stat().st_size
    with file.open('rb') as f:
        result,_=call(upload_url(url,'rupload.facebook.com'),'POST',headers={'Authorization':'OAuth '+cfg['token'],'offset':'0','file_size':str(size),'Content-Length':str(size),'Content-Type':'application/octet-stream'},body=f)
    if result.get('error') or result.get('success') is False: raise ValueError('Meta file transfer failed.')

def publish(platform,cfg,p,checkpoint):
    file=Path(p['path']); size=file.stat().st_size
    if size<=0: raise ValueError('Empty file.')
    if file.suffix.lower()!='.mp4': raise ValueError('Use MP4 (H.264/AAC) for this connector.')
    caption=p['caption'] or p['title']
    account=cfg['account_id']
    if platform=='tiktok':
        chunk=min(size,32*1024*1024); count=max(1,size//chunk)
        opts=json.loads(p.get('tiktok_options') or '{}')
        mode=opts.get('mode','inbox')
        if mode not in ('inbox','direct'): raise ValueError('Invalid TikTok mode.')
        payload={'source_info':{'source':'FILE_UPLOAD','video_size':size,'chunk_size':chunk,'total_chunk_count':count}}
        endpoint='post/publish/inbox/video/init/'
        if mode=='direct':
            payload['post_info']=direct_options(cfg,opts,file,caption)
            endpoint='post/publish/video/init/'
        d=tt(cfg,endpoint,payload)
        rid=valid_id(d['publish_id']); checkpoint(rid)
        url=upload_url(d['upload_url'],'open-upload.tiktokapis.com')
        with file.open('rb') as f:
            pos=0
            for i in range(count):
                b=f.read(size-pos if i==count-1 else chunk)
                _,code=call(url,'PUT',headers={'Content-Type':'video/mp4','Content-Length':str(len(b)),'Content-Range':f'bytes {pos}-{pos+len(b)-1}/{size}'},body=b)
                if code!=(201 if i==count-1 else 206): raise ValueError('Unexpected TikTok transfer status.')
                pos+=len(b)
        return 'processing',rid
    if platform=='facebook':
        d=graph(cfg,account+'/video_reels',form={'upload_phase':'start'})
        rid=valid_id(d['video_id']); checkpoint(rid)
        raw_meta(d['upload_url'],cfg,file)
        result=graph(cfg,account+'/video_reels',form={'upload_phase':'finish','video_id':rid,'video_state':'PUBLISHED','description':caption,'title':p['title']})
        if result.get('success') is not True: raise ValueError('Facebook did not confirm publishing request.')
        return 'processing',rid
    if platform=='instagram':
        if len(caption)>2200: raise ValueError('Instagram caption max 2200 characters.')
        d=graph(cfg,account+'/media',form={'media_type':'REELS','upload_type':'resumable','caption':caption,'share_to_feed':'true'})
        rid=valid_id(d['id']); checkpoint(rid)
        raw_meta(d.get('uri') or f"https://rupload.facebook.com/ig-api-upload/{cfg['version']}/{rid}",cfg,file)
        for _ in range(30):
            s=graph(cfg,rid,fields='status_code').get('status_code')
            if s=='FINISHED':
                result=graph(cfg,account+'/media_publish',form={'creation_id':rid})
                return 'published',valid_id(result['id'])
            if s in ('ERROR','EXPIRED'): raise ValueError('Instagram container '+s)
            time.sleep(10)
        return 'processing',rid
    raise ValueError('Unsupported platform.')

def status(platform,cfg,rid):
    rid=valid_id(rid)
    if platform=='tiktok':
        data=tt(cfg,'post/publish/status/fetch/',{'publish_id':rid}); s=data.get('status')
        if s=='PUBLISH_COMPLETE': return 'published',rid
        if s=='SEND_TO_USER_INBOX': return 'inbox',rid
        if s=='FAILED': raise ValueError('TikTok processing failed. Check TikTok before retry.')
        return 'processing',rid
    if platform=='facebook':
        s=graph(cfg,rid,fields='status').get('status',{})
        phase=s.get('publishing_phase',{}); ps=phase.get('status')
        if ps=='complete': return 'published',rid
        if s.get('video_status')=='error' or ps=='error' or any(s.get(k,{}).get('status')=='error' for k in ('uploading_phase','processing_phase')): raise ValueError('Facebook processing failed.')
        return 'processing',rid
    if platform=='instagram':
        s=graph(cfg,rid,fields='status_code').get('status_code')
        if s=='PUBLISHED': return 'published',rid
        if s in ('ERROR','EXPIRED'): raise ValueError('Instagram container '+s)
        # Do not automatically issue a second publish request on ambiguous outcomes.
        if s=='FINISHED': return 'container_ready',rid
        return 'processing',rid
    raise ValueError('Unsupported platform.')

def finish_instagram(cfg,rid):
    rid=valid_id(rid)
    if graph(cfg,rid,fields='status_code').get('status_code')!='FINISHED': raise ValueError('Container not ready. Refresh status first.')
    d=graph(cfg,cfg['account_id']+'/media_publish',form={'creation_id':rid})
    return 'published',valid_id(d['id'])
