"""Read-only stdio handshake and indexed-root checks; never print repository content."""
import asyncio,json,os,sys
from mcp import ClientSession,StdioServerParameters
from mcp.client.stdio import stdio_client
async def probe(name,root):
    exe=os.path.join(sys.argv[2],name+'.exe')
    args=['mcp','--transport','stdio',root] if name=='repowise' else []
    env=dict(os.environ,JCODEMUNCH_SHARE_SAVINGS='false',JCODEMUNCH_MAX_FOLDER_FILES='10000',REPOWISE_TELEMETRY='false')
    async with stdio_client(StdioServerParameters(command=exe,args=args,env=env)) as streams:
        async with ClientSession(*streams) as s:
            await s.initialize()
            result=await s.call_tool('get_overview',{'repo':root}) if name=='repowise' else await s.call_tool('order',{'action':'resolve_repo','args':{'path':root}})
            if result.isError:return {}
            data=json.loads(next(c.text for c in result.content if c.type=='text'))
            if name=='repowise':return {'connected':bool(data.get('title')),'head':data.get('_meta',{}).get('indexed_commit')}
            return {'connected':data.get('indexed',False) and os.path.normcase(data.get('source_root',''))==os.path.normcase(root)}
async def main():
    results=await asyncio.gather(*(probe(n,os.path.abspath(sys.argv[1])) for n in ['repowise','jcodemunch-mcp']),return_exceptions=True)
    a,b=[r if isinstance(r,dict) else {} for r in results]
    print(json.dumps({'repowise':a.get('connected',False),'jcodemunch':b.get('connected',False),'repowiseHead':a.get('head'),'transport':'stdio'}))
asyncio.run(main())
