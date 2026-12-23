//! Read-only local Windows Event Log probe. No event payload leaves the process.
use std::{
    io,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::*,
    System::{EventLog::*, Threading::*},
};

struct Event(EVT_HANDLE);
impl Event {
    fn check(h: EVT_HANDLE) -> io::Result<Self> {
        if h == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(Self(h))
        }
    }
}
impl Drop for Event {
    fn drop(&mut self) {
        unsafe {
            EvtClose(self.0);
        }
    }
}
struct Signal(HANDLE);
impl Drop for Signal {
    fn drop(&mut self) {
        unsafe {
            CloseHandle(self.0);
        }
    }
}

fn render(handle: &Event, flags: u32) -> io::Result<Vec<u16>> {
    let (mut bytes, mut count) = (0, 0);
    unsafe {
        EvtRender(0, handle.0, flags, 0, null_mut(), &mut bytes, &mut count);
        if GetLastError() != ERROR_INSUFFICIENT_BUFFER {
            return Err(io::Error::last_os_error());
        }
        let mut xml = vec![0u16; bytes.div_ceil(2) as usize];
        if EvtRender(
            0,
            handle.0,
            flags,
            bytes,
            xml.as_mut_ptr().cast(),
            &mut bytes,
            &mut count,
        ) == 0
        {
            return Err(io::Error::last_os_error());
        }
        Ok(xml)
    }
}

// Keep the signal alive as long as its subscription. Field drop order matters.
struct Subscription(Event, Signal);
impl Subscription {
    fn new(channel: &[u16], mark: Option<&Event>) -> io::Result<Self> {
        Self::open(channel,mark,true)
    }
    fn open(channel:&[u16],mark:Option<&Event>,history:bool)->io::Result<Self>{
        let flags = if mark.is_some() {
            EvtSubscribeStartAfterBookmark
        } else if history {
            EvtSubscribeStartAtOldestRecord
        } else {
            EvtSubscribeToFutureEvents
        };
        unsafe {
            let h = CreateEventW(null(), 0, 0, null());
            if h.is_null() {
                return Err(io::Error::last_os_error());
            }
            let signal = Signal(h);
            let sub = Event::check(EvtSubscribe(
                0,
                h,
                channel.as_ptr(),
                null(),
                mark.map_or(0, |m| m.0),
                null(),
                None,
                flags | EvtSubscribeStrict,
            ))?;
            Ok(Self(sub, signal))
        }
    }

    fn next(&self) -> io::Result<Option<Event>> {
        let mut event = 0;
        let mut count = 0;
        for attempt in 0..2 {
            unsafe {
                if EvtNext(self.0.0, 1, &mut event, 0, 0, &mut count) != 0 {
                    return Event::check(event).map(Some);
                }
                match GetLastError() {
                    ERROR_NO_MORE_ITEMS | ERROR_TIMEOUT => (),
                    _ => return Err(io::Error::last_os_error()),
                }
                if attempt == 0 {
                    match WaitForSingleObject(self.1.0, 2000) {
                        WAIT_OBJECT_0 => (),
                        WAIT_TIMEOUT => return Ok(None),
                        _ => return Err(io::Error::last_os_error()),
                    }
                }
            }
        }
        Ok(None)
    }
}

fn record_id(event: &Event) -> io::Result<u64> {
    let xml = String::from_utf16_lossy(&render(event, EvtRenderEventXml)?);
    xml.split_once("<EventRecordID>")
        .and_then(|(_, rest)| rest.split('<').next()?.parse().ok())
        .ok_or_else(|| io::Error::other("missing EventRecordID"))
}

pub fn follow(name:&str,history:bool,reading:impl Fn()->Option<bool>,mut receive:impl FnMut(&str))->io::Result<()>{
    let channel:Vec<_>=name.encode_utf16().chain(Some(0)).collect();
    let mut subscription=Subscription::open(&channel,None,history)?;
    let bookmark=Event::check(unsafe{EvtCreateBookmark(null())})?;
    let mut marked=false;
    loop{
        match reading(){
            None=>return Ok(()),
            Some(false)=>{
                while reading()==Some(false){std::thread::sleep(std::time::Duration::from_millis(100))}
                if reading().is_none(){return Ok(())}
                if marked{subscription=Subscription::open(&channel,Some(&bookmark),history)?}
            }
            Some(true)=>{}
        }
        if let Some(event)=subscription.next()?{
            let xml=render(&event,EvtRenderEventXml)?;
            receive(String::from_utf16_lossy(&xml).trim_end_matches('\0'));
            if unsafe{EvtUpdateBookmark(bookmark.0,event.0)}==0{return Err(io::Error::last_os_error())}
            marked=true;
        }
    }
}

pub fn verify(name: &str, limit: usize) -> io::Result<()> {
    let channel: Vec<_> = name.encode_utf16().chain(Some(0)).collect();
    let sub = Subscription::new(&channel, None)?;
    let mark = Event::check(unsafe { EvtCreateBookmark(null()) })?;
    let mut seen = 0;
    while seen < limit {
        let Some(e) = sub.next()? else { break };
        if unsafe { EvtUpdateBookmark(mark.0, e.0) } == 0 {
            return Err(io::Error::last_os_error());
        }
        seen += 1;
    }
    if seen == 0 {
        return Err(io::Error::other("no events available; resume unverified"));
    }
    // Establish the next event independently before disconnecting.
    let expected = sub
        .next()?
        .ok_or_else(|| io::Error::other("no next event; resume unverified"))?;
    let id = record_id(&expected)?;
    let xml = render(&mark, EvtRenderBookmark)?;
    drop(sub);
    let restored = Event::check(unsafe { EvtCreateBookmark(xml.as_ptr()) })?;
    let resumed = Subscription::new(&channel, Some(&restored))?;
    let next = resumed
        .next()?
        .ok_or_else(|| io::Error::other("no event after resume"))?;
    if record_id(&next)? != id {
        return Err(io::Error::other("resume mismatch"));
    }
    println!(
        "{}",
        serde_json::json!({"seen":seen,"resumed_at":id,"verified":true})
    );
    Ok(())
}
