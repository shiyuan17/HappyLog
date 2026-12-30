import React from 'react'
import {useT} from './i18n'

const encodings={
  utf8:'UTF-8',gb18030:'GB18030',big5:'Big5',shift_jis:'Shift-JIS','euc-kr':'EUC-KR',
  'windows-1252':'Windows-1252',utf16le:'UTF-16 LE',utf16be:'UTF-16 BE'
}
const aliases={gbk:'gb18030',sjis:'shift_jis','shift-jis':'shift_jis',euc_kr:'euc-kr',cp949:'euc-kr',
  windows1252:'windows-1252','utf-16le':'utf16le','utf-16be':'utf16be'}

export default function EncodingSelect({actual,value='',...props}){
  const t=useT()
  return <select value={aliases[value]||value} {...props}>
    <option value="">{actual&&!value?`${t('自动探测')} · ${actual.toUpperCase()}`:t('自动探测')}</option>
    {Object.entries(encodings).map(([key,label])=><option key={key} value={key}>{label}</option>)}
  </select>
}
