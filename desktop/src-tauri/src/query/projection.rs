use super::{Event, Mark};
use std::ops::Range;

#[derive(Default)]
pub(super) struct Batch {
    events: Vec<Event>,
    schemas: Vec<Vec<String>>,
    text: String,
    pub previous_raw: String,
}

pub(super) enum Record {
    Full(usize),
    Packed {
        mark: Mark,
        end: u64,
        order: Option<i64>,
        ms: Option<f64>,
        schema: usize,
        level: Range<usize>,
        service: Range<usize>,
        trace: Range<usize>,
        facets: [Option<Range<usize>>; 3],
    },
}

pub(super) struct Fields<'a> {
    pub full: Option<&'a Event>,
    pub mark: Mark,
    pub end: u64,
    pub order: Option<i64>,
    pub ms: Option<f64>,
    pub level: &'a str,
    pub service: &'a str,
    pub trace: &'a str,
    pub facets: [Option<&'a str>; 3],
    schema: &'a [String],
}

impl Fields<'_> {
    pub fn names(&self) -> impl Iterator<Item = &String> {
        self.schema
            .iter()
            .chain(self.full.into_iter().flat_map(|event| event.fields.keys()))
    }
}

impl Batch {
    pub fn store(&mut self, event: Event, compact: bool) -> Record {
        if !compact {
            self.events.push(event);
            return Record::Full(self.events.len() - 1);
        }
        self.previous_raw = event.raw;
        if self
            .schemas
            .last()
            .is_none_or(|schema| !schema.iter().eq(event.fields.keys()))
        {
            self.schemas.push(event.fields.keys().cloned().collect());
        }
        let mut pack = |value: &str| {
            let start = self.text.len();
            self.text.push_str(value);
            start..self.text.len()
        };
        Record::Packed {
            mark: Mark {
                line: event.line,
                offset: event.offset,
            },
            end: event.end,
            order: event.order,
            ms: event.ms,
            schema: self.schemas.len() - 1,
            level: pack(&event.level),
            service: pack(&event.service),
            trace: pack(&event.trace),
            facets: ["status", "kind", "type"]
                .map(|key| event.fields.get(key).map(|value| pack(value))),
        }
    }

    pub fn fields(&self, record: Record) -> Fields<'_> {
        match record {
            Record::Full(index) => {
                let event = &self.events[index];
                Fields {
                    full: Some(event),
                    mark: Mark {
                        line: event.line,
                        offset: event.offset,
                    },
                    end: event.end,
                    order: event.order,
                    ms: event.ms,
                    level: &event.level,
                    service: &event.service,
                    trace: &event.trace,
                    facets: ["status", "kind", "type"]
                        .map(|key| event.fields.get(key).map(String::as_str)),
                    schema: &[],
                }
            }
            Record::Packed {
                mark,
                end,
                order,
                ms,
                schema,
                level,
                service,
                trace,
                facets,
            } => Fields {
                full: None,
                mark,
                end,
                order,
                ms,
                level: &self.text[level],
                service: &self.text[service],
                trace: &self.text[trace],
                facets: facets.map(|range| range.map(|range| &self.text[range])),
                schema: &self.schemas[schema],
            },
        }
    }
}
