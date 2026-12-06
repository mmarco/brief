"""Merge only the requested MCP entries; preserve unrelated TOML and comments."""
import json, os, sys, tempfile
from pathlib import Path
import tomlkit

def merge_mcp_config(original: str, servers: dict) -> str:
    doc=tomlkit.parse(original)
    if 'mcp_servers' not in doc: doc['mcp_servers']=tomlkit.table()
    for name,entry in servers.items():
        if name not in doc['mcp_servers']: doc['mcp_servers'][name]=tomlkit.table()
        target=doc['mcp_servers'][name]
        for key,value in entry.items():
            if isinstance(value,dict):
                if key not in target: target[key]=tomlkit.table()
                for child,child_value in value.items():target[key][child]=child_value
            else: target[key]=value
    return tomlkit.dumps(doc)

def update_file(config: Path,servers: dict):
    old=config.read_text(encoding='utf-8-sig') if config.exists() else ''
    new=merge_mcp_config(old,servers)
    if new==old:return False
    backup=config.with_suffix(config.suffix+'.brief-backup')
    if config.exists() and not backup.exists():backup.write_text(old,encoding='utf-8')
    config.parent.mkdir(parents=True,exist_ok=True)
    fd,tmp=tempfile.mkstemp(dir=config.parent,prefix='.brief-mcp-',suffix='.tmp')
    try:
        with os.fdopen(fd,'w',encoding='utf-8',newline='\n') as stream:stream.write(new);stream.flush();os.fsync(stream.fileno())
        os.replace(tmp,config)
    finally:
        if os.path.exists(tmp):os.unlink(tmp)
    return True
if __name__=='__main__':
    update_file(Path(sys.argv[1]),json.loads(Path(sys.argv[2]).read_text(encoding='utf-8')))
    print('MCP configuration merged; existing settings preserved')
