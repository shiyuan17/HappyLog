import React from 'react'
import {IconX} from '@tabler/icons-react'
import logo from './happylog.svg'
import {I18nContext,useT} from './i18n'
import {useDialog} from './Tools'

function releaseLabel(info,language,t){
  if(!info.releaseDate)return info.commit?t('开发构建 · {commit}',{commit:info.commit}):t('开发构建')
  const [year,month,day]=info.releaseDate.split('-').map(Number)
  const date=new Date(Date.UTC(year,month-1,day))
  if([year,month,day].some(Number.isNaN)||date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day)return t('开发构建')
  const formatted=new Intl.DateTimeFormat(language,{timeZone:'UTC',year:'numeric',month:'long',day:'numeric'}).format(date)
  return t('发布于 {date}',{date:formatted})
}

export default function AboutDialog({info,close}){
  const t=useT()
  const language=React.useContext(I18nContext)
  const dialog=useDialog(close)
  const year=info.releaseDate?.slice(0,4)||String(new Date().getFullYear())
  return <dialog {...dialog} className="about-dialog" aria-labelledby="about-title">
    <header className="about-header">
      <h2 id="about-title">{t('关于 HappyLog')}</h2>
      <button className="icon" title={t('关闭')} aria-label={t('关闭')} onClick={close}><IconX/></button>
    </header>
    <div className="about-body">
      <img className="about-logo" src={logo} width="64" height="64" alt=""/>
      <div className="about-name">HappyLog</div>
      <div className="about-version">{t('版本 {version}',{version:info.version})}</div>
      <div className="about-release">{releaseLabel(info,language,t)}</div>
      <p className="about-description">{t('本地日志查看、检索与分析工具')}</p>
      <small className="about-copyright">© {year} HappyLog</small>
    </div>
    <footer><button className="btn primary" onClick={close}>{t('确定')}</button></footer>
  </dialog>
}
