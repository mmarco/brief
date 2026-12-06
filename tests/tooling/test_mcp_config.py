import unittest, importlib.util
from pathlib import Path
import tomllib
spec=importlib.util.spec_from_file_location('config',Path(__file__).resolve().parents[2]/'scripts/windows/mcp_config.py')
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
class MCPConfigTests(unittest.TestCase):
 def test_preserves_comments_quoted_server_and_env(self):
  old='# keep this comment\\n["mcp_servers"."node_repl"]\\ncommand="old"\\n["mcp_servers"."node_repl".env]\\nTOKEN="sentinel"\\n'.replace('\\n','\n')
  servers={'repowise':{'command':r'C:\\María & tools\\repowise.exe','args':['mcp','--transport','stdio']}}
  new=module.merge_mcp_config(old,servers)
  self.assertEqual(tomllib.loads(old)['mcp_servers']['node_repl'],tomllib.loads(new)['mcp_servers']['node_repl'])
  self.assertIn('# keep this comment',new)
  self.assertEqual(module.merge_mcp_config(new,servers),new)
 def test_malformed_config_does_not_get_replaced(self):
  with self.assertRaises(Exception):module.merge_mcp_config('[broken',{})
 def test_existing_target_environment_survives_merge(self):
  old='[mcp_servers.repowise.env]\nKEEP="sentinel"\n'
  new=module.merge_mcp_config(old,{'repowise':{'env':{'REPOWISE_TELEMETRY':'false'}}})
  self.assertEqual(tomllib.loads(new)['mcp_servers']['repowise']['env']['KEEP'],'sentinel')
 def test_interrupted_replace_preserves_original_and_backup(self):
  import tempfile
  from unittest.mock import patch
  with tempfile.TemporaryDirectory(prefix='brief-mcp-') as directory:
   file=Path(directory)/'config.toml';file.write_text('# keep\nother=true\n',encoding='utf8')
   with patch.object(module.os,'replace',side_effect=OSError('sharing violation')):
    with self.assertRaises(OSError):module.update_file(file,{'repowise':{'command':'literal path'}})
   self.assertEqual(file.read_text(encoding='utf8'),'# keep\nother=true\n')
   self.assertEqual(file.with_suffix('.toml.brief-backup').read_text(encoding='utf8'),file.read_text(encoding='utf8'))
   self.assertFalse(list(Path(directory).glob('*.tmp')))
if __name__=='__main__':unittest.main()
