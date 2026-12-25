import {previewDocument} from './previewModel.js'

self.onmessage=({data})=>{
  try{self.postMessage(previewDocument(data.raw,data.hint))}
  catch{self.postMessage(null)}
}
