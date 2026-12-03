//! The JSONL writer (schemas/README.md): one record per line in canonical
//! order, every reference a surrogate, every path interned, every closed
//! vocabulary an index into the header's dictionaries. Written to match core's
//! own encoder byte for byte — an independent second encoder, so the only
//! thing to get right is the order of everything.

use crate::json;
use crate::model::{Anchor, Edge, Entity, Key, Literal, Model, utf16_cmp};
use std::collections::HashMap;
use std::io::{self, Write};

/// The contract version a file states follows what it holds: 1.1.0 added the
/// edge `member` (MM-6), 1.4.0 a module with a disambiguator, a directory
/// (MM-10). A model that holds neither is written as 1.0.0, byte for byte what
/// it was, so an extractor's snapshot moves only when it starts writing one.
const SCHEMA_VERSION: &str = "1.0.0";
const SCHEMA_VERSION_MEMBER: &str = "1.1.0";
const SCHEMA_VERSION_DIRECTORY: &str = "1.4.0";

/// A module names itself (`m` is its own `i`) whatever its disambiguator: a
/// directory `(P, "", "dir")` does (MM-10). An empty-symbol entity that is no
/// `TModule`, a nameless `(P, "", "12:3")`, is not one: its `m` is P's module.
fn names_itself(entity: &Entity) -> bool {
    entity.key.symbol.is_empty() && (entity.key.d.is_none() || entity.traits.contains(&"TModule"))
}

#[derive(Debug)]
pub enum WriteError {
    /// Two entities share a natural key: an id-scheme gap, never tolerated.
    DuplicateKey(String),
    /// A reference no record declares: unwritable by construction of the format.
    Dangling {
        from: String,
        to: String,
    },
    /// An entity whose module declares no module entity.
    NoModule(String),
    Io(io::Error),
}

impl std::fmt::Display for WriteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            WriteError::DuplicateKey(key) => write!(f, "duplicate natural key: {key}"),
            WriteError::Dangling { from, to } => {
                write!(f, "{from} references an entity this model does not declare: {to}")
            }
            WriteError::NoModule(key) => write!(f, "entity {key} names a module that declares no module entity"),
            WriteError::Io(error) => write!(f, "{error}"),
        }
    }
}

impl From<io::Error> for WriteError {
    fn from(error: io::Error) -> Self {
        WriteError::Io(error)
    }
}

pub struct Counts {
    pub files: usize,
    pub entities: usize,
    pub edges: usize,
}

impl Counts {
    /// Header, files, entities, edges, trailer.
    pub fn records(&self) -> usize {
        self.files + self.entities + self.edges + 2
    }
}

fn sorted_distinct<'a>(values: impl IntoIterator<Item = &'a str>) -> Vec<&'a str> {
    let mut out: Vec<&str> = values.into_iter().collect();
    out.sort_by(|a, b| utf16_cmp(a, b));
    out.dedup();
    out
}

fn index_of<'a>(values: &[&'a str]) -> HashMap<&'a str, usize> {
    values
        .iter()
        .enumerate()
        .map(|(index, value)| (*value, index))
        .collect()
}

/// Writes the model, LF-terminated, to `out`.
pub fn write(model: &Model, out: &mut dyn Write) -> Result<Counts, WriteError> {
    // 1. Canonical order is the surrogate assignment.
    let mut entities: Vec<&Entity> = model.entities.iter().collect();
    entities.sort_by(|a, b| a.key.canonical_cmp(&b.key));

    let lang = model.lang;
    let mut surrogate_of: HashMap<&Key, usize> = HashMap::with_capacity(entities.len());
    let mut module_surrogate: HashMap<&str, usize> = HashMap::new();
    for (index, entity) in entities.iter().enumerate() {
        if surrogate_of.insert(&entity.key, index).is_some() {
            return Err(WriteError::DuplicateKey(entity.key.render(lang)));
        }
        // 2. Any other record's `m` names the UNdisambiguated module of its path,
        // so a directory `acme` is never taken for the stub `acme` an import names.
        if entity.key.is_module() {
            module_surrogate.insert(&*entity.key.module, index);
        }
    }
    let reference = |key: &Key, from: &Key| -> Result<usize, WriteError> {
        surrogate_of.get(key).copied().ok_or_else(|| WriteError::Dangling {
            from: from.render(lang),
            to: key.render(lang),
        })
    };

    // 3. The file table: every path any record can name, interned once, sorted.
    let mut paths: Vec<&str> = Vec::new();
    for entity in &entities {
        if let Some(anchor) = &entity.anchor {
            paths.push(&anchor.file);
        }
        if let Some(defined_in) = &entity.defined_in {
            paths.extend(defined_in.iter().map(String::as_str));
        }
    }
    paths.extend(model.edges.iter().map(|edge| &*edge.anchor.file));
    let files = sorted_distinct(paths);
    let file_ref = index_of(&files);

    // 4. Dictionaries: what this model actually uses, sorted.
    let kinds = sorted_distinct(entities.iter().map(|e| e.kind));
    let traits = sorted_distinct(entities.iter().flat_map(|e| e.traits.iter().copied()));
    let edge_kinds = sorted_distinct(model.edges.iter().map(|e| e.kind));
    let provenances = sorted_distinct(model.edges.iter().map(|e| e.provenance));
    let kind_ref = index_of(&kinds);
    let trait_ref = index_of(&traits);
    let edge_kind_ref = index_of(&edge_kinds);
    let provenance_ref = index_of(&provenances);

    let anchor = |line: &mut String, anchor: &Anchor| {
        json::integers(
            line,
            [file_ref[&*anchor.file], anchor.start as usize, anchor.end as usize],
        );
    };

    let mut line = String::with_capacity(256);

    line.push_str("{\"t\":\"header\",\"schemaVersion\":");
    let names_a_member = model.edges.iter().any(|edge| edge.member.is_some());
    let holds_a_disambiguated_module = entities
        .iter()
        .any(|entity| entity.key.d.is_some() && names_itself(entity));
    json::string(
        &mut line,
        if holds_a_disambiguated_module {
            SCHEMA_VERSION_DIRECTORY
        } else if names_a_member {
            SCHEMA_VERSION_MEMBER
        } else {
            SCHEMA_VERSION
        },
    );
    line.push_str(",\"lang\":");
    json::string(&mut line, lang);
    line.push_str(",\"extractor\":");
    object(&mut line, &model.extractor);
    line.push_str(",\"root\":");
    json::string(&mut line, &model.root);
    if let Some(repository) = &model.repository {
        line.push_str(",\"repository\":");
        object(&mut line, repository);
    }
    line.push_str(",\"dict\":{\"kinds\":");
    json::strings(&mut line, kinds.iter().copied());
    line.push_str(",\"traits\":");
    json::strings(&mut line, traits.iter().copied());
    line.push_str(",\"edges\":");
    json::strings(&mut line, edge_kinds.iter().copied());
    line.push_str(",\"provenance\":");
    json::strings(&mut line, provenances.iter().copied());
    line.push_str("}}\n");
    out.write_all(line.as_bytes())?;

    for (index, path) in files.iter().enumerate() {
        line.clear();
        line.push_str(&format!("{{\"t\":\"f\",\"i\":{index},\"path\":"));
        json::string(&mut line, path);
        line.push_str("}\n");
        out.write_all(line.as_bytes())?;
    }

    for (index, entity) in entities.iter().enumerate() {
        let module_index = if names_itself(entity) {
            index
        } else {
            *module_surrogate
                .get(&*entity.key.module)
                .ok_or_else(|| WriteError::NoModule(entity.key.render(lang)))?
        };
        line.clear();
        line.push_str(&format!(
            "{{\"t\":\"e\",\"i\":{index},\"k\":{},\"tr\":",
            kind_ref[entity.kind]
        ));
        json::integers(&mut line, entity.traits.iter().map(|t| trait_ref[t]));
        line.push_str(&format!(",\"m\":{module_index},\"s\":"));
        // A module writes its own path in the symbol slot; everything else its
        // path below the module.
        json::string(
            &mut line,
            if index == module_index {
                &entity.key.module
            } else {
                &entity.key.symbol
            },
        );
        if let Some(d) = &entity.key.d {
            line.push_str(",\"d\":");
            json::string(&mut line, d);
        }
        // Trait keys, in core's ENTITY_KEY_ORDER.
        if let Some(name) = &entity.name {
            line.push_str(",\"name\":");
            json::string(&mut line, name);
        }
        if let Some(signature) = &entity.signature {
            line.push_str(",\"signature\":");
            json::string(&mut line, signature);
        }
        if let Some(declared_type) = &entity.declared_type {
            line.push_str(&format!(",\"declaredType\":{}", reference(declared_type, &entity.key)?));
        }
        if let Some(is_stub) = entity.is_stub {
            line.push_str(if is_stub {
                ",\"isStub\":true"
            } else {
                ",\"isStub\":false"
            });
        }
        if let Some(parent) = &entity.parent {
            line.push_str(&format!(",\"parent\":{}", reference(parent, &entity.key)?));
        }
        if let Some(attached_to) = &entity.attached_to {
            line.push_str(&format!(",\"attachedTo\":{}", reference(attached_to, &entity.key)?));
        }
        if let Some(parameters) = &entity.parameters {
            let mut refs = Vec::with_capacity(parameters.len());
            for parameter in parameters {
                refs.push(reference(parameter, &entity.key)?);
            }
            line.push_str(",\"parameters\":");
            json::integers(&mut line, refs);
        }
        if let Some(defined_in) = &entity.defined_in {
            line.push_str(",\"definedIn\":");
            json::integers(&mut line, defined_in.iter().map(|path| file_ref[path.as_str()]));
        }
        if let Some(comments) = &entity.comments {
            line.push_str(",\"comments\":");
            json::strings(&mut line, comments.iter().map(String::as_str));
        }
        if let Some(metrics) = &entity.metrics {
            // Key-sorted: the wire spelling core reads back in order.
            let mut metrics = metrics.clone();
            metrics.sort_by(|(a, _), (b, _)| utf16_cmp(a, b));
            line.push_str(",\"metrics\":{");
            for (index, (key, value)) in metrics.iter().enumerate() {
                if index > 0 {
                    line.push(',');
                }
                json::key(&mut line, key);
                line.push_str(&value.to_string());
            }
            line.push('}');
        }
        if let Some(value) = &entity.value {
            line.push_str(",\"value\":");
            literal(&mut line, value, &|key| reference(key, &entity.key))?;
        }
        if let Some(entity_anchor) = &entity.anchor {
            line.push_str(",\"anchor\":");
            anchor(&mut line, entity_anchor);
        }
        line.push_str("}\n");
        out.write_all(line.as_bytes())?;
    }

    // Edges: by `f`, `o`, edge kind, anchor (file, start, end), provenance,
    // member (absent first: `None < Some`).
    let mut edges: Vec<(usize, usize, &Edge)> = Vec::with_capacity(model.edges.len());
    for edge in &model.edges {
        edges.push((
            reference(&edge.from, &edge.from)?,
            reference(&edge.to, &edge.from)?,
            edge,
        ));
    }
    edges.sort_by(|(af, ao, a), (bf, bo, b)| {
        af.cmp(bf)
            .then(ao.cmp(bo))
            .then_with(|| utf16_cmp(a.kind, b.kind))
            .then_with(|| file_ref[&*a.anchor.file].cmp(&file_ref[&*b.anchor.file]))
            .then(a.anchor.start.cmp(&b.anchor.start))
            .then(a.anchor.end.cmp(&b.anchor.end))
            .then_with(|| utf16_cmp(a.provenance, b.provenance))
            .then_with(|| match (&a.member, &b.member) {
                (Some(a), Some(b)) => utf16_cmp(a, b),
                (a, b) => a.is_some().cmp(&b.is_some()),
            })
    });
    for (from, to, edge) in &edges {
        line.clear();
        line.push_str(&format!(
            "{{\"t\":\"x\",\"k\":{},\"f\":{from},\"o\":{to},\"p\":{}",
            edge_kind_ref[edge.kind], provenance_ref[edge.provenance]
        ));
        // core's EDGE_KEY_ORDER: member, candidates, arguments, isRead, isWrite, anchor.
        if let Some(member) = &edge.member {
            line.push_str(",\"member\":");
            json::string(&mut line, member);
        }
        if let Some(candidates) = &edge.candidates {
            let refs = candidates
                .iter()
                .map(|candidate| reference(candidate, &edge.from).map(|surrogate| surrogate.to_string()))
                .collect::<Result<Vec<String>, WriteError>>()?;
            line.push_str(&format!(",\"candidates\":[{}]", refs.join(",")));
        }
        if let Some(arguments) = edge.arguments.as_ref().filter(|arguments| !arguments.is_empty()) {
            line.push_str(",\"arguments\":[");
            for (index, argument) in arguments.iter().enumerate() {
                if index > 0 {
                    line.push(',');
                }
                line.push_str("{\"name\":");
                json::string(&mut line, &argument.name);
                line.push_str(",\"value\":");
                literal(&mut line, &argument.value, &|key| reference(key, &edge.from))?;
                line.push('}');
            }
            line.push(']');
        }
        if let Some((read, write)) = edge.access {
            line.push_str(&format!(",\"isRead\":{read},\"isWrite\":{write}"));
        }
        line.push_str(",\"anchor\":");
        anchor(&mut line, &edge.anchor);
        line.push_str("}\n");
        out.write_all(line.as_bytes())?;
    }

    let counts = Counts {
        files: files.len(),
        entities: entities.len(),
        edges: edges.len(),
    };
    line.clear();
    line.push_str(&format!(
        "{{\"t\":\"eof\",\"counts\":{{\"files\":{},\"entities\":{},\"edges\":{}}}}}\n",
        counts.files, counts.entities, counts.edges
    ));
    out.write_all(line.as_bytes())?;
    out.flush()?;
    Ok(counts)
}

/// A literal (METAMODEL §1.6): `k` first, then its one field; a type is a
/// surrogate like every reference.
fn literal(
    line: &mut String,
    value: &Literal,
    reference: &dyn Fn(&Key) -> Result<usize, WriteError>,
) -> Result<(), WriteError> {
    match value {
        Literal::String(text) => {
            line.push_str("{\"k\":\"string\",\"v\":");
            json::string(line, text);
            line.push('}');
        }
        Literal::Number(text) => {
            line.push_str("{\"k\":\"number\",\"v\":");
            json::string(line, text);
            line.push('}');
        }
        Literal::Boolean(flag) => line.push_str(&format!("{{\"k\":\"boolean\",\"v\":{flag}}}")),
        Literal::Null => line.push_str("{\"k\":\"null\"}"),
        Literal::Enum { ty, name } => {
            line.push_str(&format!("{{\"k\":\"enum\",\"type\":{},\"name\":", reference(ty)?));
            json::string(line, name);
            line.push('}');
        }
        Literal::Type(key) => line.push_str(&format!("{{\"k\":\"type\",\"type\":{}}}", reference(key)?)),
        Literal::Array(items) => {
            line.push_str("{\"k\":\"array\",\"items\":[");
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    line.push(',');
                }
                literal(line, item, reference)?;
            }
            line.push_str("]}");
        }
        Literal::Unevaluated(source) => {
            line.push_str("{\"k\":\"unevaluated\",\"source\":");
            json::string(line, source);
            line.push('}');
        }
    }
    Ok(())
}

fn object(line: &mut String, pairs: &[(&'static str, String)]) {
    line.push('{');
    for (index, (key, value)) in pairs.iter().enumerate() {
        if index > 0 {
            line.push(',');
        }
        json::key(line, key);
        json::string(line, value);
    }
    line.push('}');
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::NamedArgument;

    /// A file module, keyed by a path that needs no escaping.
    fn file(path: &str) -> Entity {
        let mut entity = Entity::new(Key::module(path), "file", &["TNamed", "TModule", "TWithChildren"]);
        entity.name = Some(path.to_owned());
        entity.is_stub = Some(false);
        entity.defined_in = Some(vec![path.to_owned()]);
        entity
    }

    fn model(entities: Vec<Entity>, edges: Vec<Edge>) -> Model {
        Model {
            lang: "rb",
            extractor: vec![("name", "codegraph-ruby".into()), ("version", "0.0.0".into())],
            root: "src".into(),
            repository: None,
            entities,
            edges,
        }
    }

    fn written(model: &Model) -> String {
        let mut out = Vec::new();
        write(model, &mut out).expect("writes");
        String::from_utf8(out).expect("utf-8")
    }

    #[test]
    fn writes_the_candidates_of_an_uncertain_call_as_surrogates_before_the_anchor() {
        let a = file("a.rb");
        let b = file("b.rb");
        let c = file("c.rb");
        let edge = Edge {
            kind: "invocation",
            from: a.key.clone(),
            to: b.key.clone(),
            provenance: "dynamic-candidate",
            anchor: Anchor {
                file: "a.rb".into(),
                start: 3,
                end: 3,
            },
            access: None,
            candidates: Some(vec![b.key.clone(), c.key.clone()]),
            arguments: None,
            member: None,
        };
        let text = written(&model(vec![a, b, c], vec![edge]));
        // core's key order (packages/core/src/jsonl.ts): candidates, isRead, isWrite, anchor.
        assert!(
            text.contains(r#"{"t":"x","k":0,"f":0,"o":1,"p":0,"candidates":[1,2],"anchor":[0,3,3]}"#),
            "{text}"
        );
    }

    #[test]
    fn writes_a_declared_type_and_annotation_arguments_in_cores_key_order() {
        let a = file("a.py");
        let mut class = Entity::new(a.key.member("Color"), "class", &["TNamed"]);
        class.name = Some("Color".into());
        let mut variable = Entity::new(a.key.member("DEFAULT"), "variable", &["TNamed", "TTypedEntity"]);
        variable.name = Some("DEFAULT".into());
        variable.signature = Some("DEFAULT".into());
        variable.declared_type = Some(Box::new(class.key.clone()));
        variable.value = Some(Box::new(Literal::Enum {
            ty: class.key.clone(),
            name: "RED".into(),
        }));
        let edge = Edge {
            kind: "annotationUse",
            from: variable.key.clone(),
            to: class.key.clone(),
            provenance: "declared",
            anchor: Anchor {
                file: "a.py".into(),
                start: 2,
                end: 2,
            },
            access: None,
            candidates: None,
            arguments: Some(vec![
                NamedArgument {
                    name: "path".into(),
                    value: Literal::String("/orders".into()),
                },
                NamedArgument {
                    name: "methods".into(),
                    value: Literal::Array(vec![Literal::String("GET".into())]),
                },
                NamedArgument {
                    name: "arg2".into(),
                    value: Literal::Type(class.key.clone()),
                },
            ]),
            member: None,
        };
        let text = written(&model(vec![a, class, variable], vec![edge]));
        // core's ENTITY_KEY_ORDER: name, signature, declaredType, isStub, …, value, anchor.
        assert!(
            text.contains(r#""s":"DEFAULT","name":"DEFAULT","signature":"DEFAULT","declaredType":1,"value":{"k":"enum","type":1,"name":"RED"}}"#),
            "{text}"
        );
        // core's EDGE_KEY_ORDER: candidates, arguments, isRead, isWrite, anchor.
        assert!(
            text.contains(
                r#""p":0,"arguments":[{"name":"path","value":{"k":"string","v":"/orders"}},{"name":"methods","value":{"k":"array","items":[{"k":"string","v":"GET"}]}},{"name":"arg2","value":{"k":"type","type":1}}],"anchor":[0,2,2]}"#
            ),
            "{text}"
        );
        // An empty list is omitted, as core omits it: the edge kind vouches for the key.
        let mut bare = model(vec![file("b.py"), file("c.py")], vec![]);
        bare.edges.push(Edge {
            kind: "annotationUse",
            from: Key::module("b.py"),
            to: Key::module("c.py"),
            provenance: "declared",
            anchor: Anchor {
                file: "b.py".into(),
                start: 1,
                end: 1,
            },
            access: None,
            candidates: None,
            arguments: Some(Vec::new()),
            member: None,
        });
        assert!(written(&bare).contains(r#""p":0,"anchor":[0,1,1]}"#));
    }

    #[test]
    fn writes_sections_in_order_with_dense_surrogates_whatever_the_input_order() {
        let b = file("b.rb");
        let a = file("a.rb");
        let edge = Edge {
            kind: "import",
            from: b.key.clone(),
            to: a.key.clone(),
            provenance: "declared",
            anchor: Anchor {
                file: "b.rb".into(),
                start: 1,
                end: 1,
            },
            access: None,
            candidates: None,
            arguments: None,
            member: None,
        };
        let text = written(&model(vec![b, a], vec![edge]));
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(
            lines,
            vec![
                r#"{"t":"header","schemaVersion":"1.0.0","lang":"rb","extractor":{"name":"codegraph-ruby","version":"0.0.0"},"root":"src","dict":{"kinds":["file"],"traits":["TModule","TNamed","TWithChildren"],"edges":["import"],"provenance":["declared"]}}"#,
                r#"{"t":"f","i":0,"path":"a.rb"}"#,
                r#"{"t":"f","i":1,"path":"b.rb"}"#,
                r#"{"t":"e","i":0,"k":0,"tr":[1,0,2],"m":0,"s":"a.rb","name":"a.rb","isStub":false,"definedIn":[0]}"#,
                r#"{"t":"e","i":1,"k":0,"tr":[1,0,2],"m":1,"s":"b.rb","name":"b.rb","isStub":false,"definedIn":[1]}"#,
                r#"{"t":"x","k":0,"f":1,"o":0,"p":0,"anchor":[1,1,1]}"#,
                r#"{"t":"eof","counts":{"files":2,"entities":2,"edges":1}}"#,
            ]
        );
        assert!(text.ends_with("}\n"));
    }

    /// MM-6: two calls on one line to two members of one stub stay two edges,
    /// ordered by member with the absent one first, whatever the input order;
    /// `member` is written first among the optional keys, as core writes it.
    #[test]
    fn writes_the_member_of_a_stub_in_cores_place_and_order() {
        let a = file("a.ex");
        let mut repo = Entity::new(
            Key::module("Ecto.Repo"),
            "module",
            &["TNamed", "TModule", "TWithChildren"],
        );
        repo.is_stub = Some(true);
        repo.defined_in = Some(Vec::new());
        let call = |member: Option<&str>| Edge {
            kind: "access",
            from: a.key.clone(),
            to: repo.key.clone(),
            provenance: "declared",
            anchor: Anchor {
                file: "a.ex".into(),
                start: 4,
                end: 4,
            },
            access: Some((true, false)),
            candidates: None,
            arguments: None,
            member: member.map(str::to_owned),
        };
        let edges = vec![
            call(Some("insert/2")),
            call(None),
            call(Some("délai\"")),
            call(Some("get/2")),
        ];
        let mut reversed = edges.clone();
        reversed.reverse();
        let forward = written(&model(vec![a.clone(), repo.clone()], edges));
        assert_eq!(forward, written(&model(vec![a, repo], reversed)));
        let x: Vec<&str> = forward.lines().filter(|line| line.starts_with(r#"{"t":"x""#)).collect();
        assert_eq!(
            x,
            vec![
                r#"{"t":"x","k":0,"f":1,"o":0,"p":0,"isRead":true,"isWrite":false,"anchor":[0,4,4]}"#,
                r#"{"t":"x","k":0,"f":1,"o":0,"p":0,"member":"délai\"","isRead":true,"isWrite":false,"anchor":[0,4,4]}"#,
                r#"{"t":"x","k":0,"f":1,"o":0,"p":0,"member":"get/2","isRead":true,"isWrite":false,"anchor":[0,4,4]}"#,
                r#"{"t":"x","k":0,"f":1,"o":0,"p":0,"member":"insert/2","isRead":true,"isWrite":false,"anchor":[0,4,4]}"#,
            ]
        );
        // A model that names a member is a 1.1.0 file; one that names none keeps 1.0.0's bytes.
        assert!(
            forward.starts_with(r#"{"t":"header","schemaVersion":"1.1.0","#),
            "{forward}"
        );
    }

    /// MM-10 (contract 1.4.0): a module names itself whatever its disambiguator, so a
    /// directory `(acme, "", "dir")` and the stub `acme` an import names are two modules;
    /// every other record's `m` is the UNdisambiguated module of its path, a nameless
    /// `(P, "", "12:3")` that is no module included.
    #[test]
    fn a_directory_names_itself_beside_a_stub_of_its_path_and_holds_no_keyed_entity() {
        let mut directory = Entity::new(
            Key::module("acme").disambiguated("dir"),
            "directory",
            &["TNamed", "TModule", "TWithChildren"],
        );
        directory.name = Some("acme".into());
        directory.is_stub = Some(false);
        directory.defined_in = Some(vec!["acme/".into()]);
        let mut stub = Entity::new(Key::module("acme"), "module", &["TNamed", "TModule", "TWithChildren"]);
        stub.is_stub = Some(true);
        stub.defined_in = Some(Vec::new());
        let mut below_stub = Entity::new(Key::module("acme").member("Order"), "class", &["TNamed", "TChildOf"]);
        below_stub.parent = Some(stub.key.clone());
        let mut order = file("acme%2Forder.py");
        order.traits = vec!["TNamed", "TModule", "TWithChildren", "TChildOf"];
        order.defined_in = Some(vec!["acme/order.py".into()]);
        order.parent = Some(directory.key.clone());
        let mut nameless = Entity::new(
            Key::module("acme%2Forder.py").disambiguated("12:3"),
            "function",
            &["TNamed"],
        );
        nameless.name = Some("<lambda>".into());
        let text = written(&model(vec![order, nameless, below_stub, stub, directory], vec![]));
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(
            lines[..5],
            [
                r#"{"t":"header","schemaVersion":"1.4.0","lang":"rb","extractor":{"name":"codegraph-ruby","version":"0.0.0"},"root":"src","dict":{"kinds":["class","directory","file","function","module"],"traits":["TChildOf","TModule","TNamed","TWithChildren"],"edges":[],"provenance":[]}}"#,
                r#"{"t":"f","i":0,"path":"acme/"}"#,
                r#"{"t":"f","i":1,"path":"acme/order.py"}"#,
                // canonical order: the stub (no `d`) before the directory, the class below the stub after both.
                r#"{"t":"e","i":0,"k":4,"tr":[2,1,3],"m":0,"s":"acme","isStub":true,"definedIn":[]}"#,
                r#"{"t":"e","i":1,"k":1,"tr":[2,1,3],"m":1,"s":"acme","d":"dir","name":"acme","isStub":false,"definedIn":[0]}"#,
            ]
        );
        assert_eq!(
            lines[5..9],
            [
                r#"{"t":"e","i":2,"k":0,"tr":[2,0],"m":0,"s":"Order","parent":0}"#,
                r#"{"t":"e","i":3,"k":2,"tr":[2,1,3,0],"m":3,"s":"acme%2Forder.py","name":"acme%2Forder.py","isStub":false,"parent":1,"definedIn":[1]}"#,
                r#"{"t":"e","i":4,"k":3,"tr":[2],"m":3,"s":"","d":"12:3","name":"<lambda>"}"#,
                r#"{"t":"eof","counts":{"files":2,"entities":5,"edges":0}}"#,
            ]
        );
    }

    /// The header states the version of what the file holds: a disambiguated module is
    /// 1.4.0 whether or not an edge names a member; without one the bytes stay 1.0.0's
    /// or 1.1.0's, so an extractor that writes no directory keeps its snapshot.
    #[test]
    fn a_file_that_holds_a_disambiguated_module_says_1_4_0_and_no_other_does() {
        let mut directory = Entity::new(
            Key::module("lib").disambiguated("dir"),
            "directory",
            &["TNamed", "TModule", "TWithChildren"],
        );
        directory.defined_in = Some(vec!["lib/".into()]);
        let a = file("a.rb");
        let member = Edge {
            kind: "invocation",
            from: a.key.clone(),
            to: a.key.member("x"),
            provenance: "declared",
            anchor: Anchor {
                file: "a.rb".into(),
                start: 1,
                end: 1,
            },
            access: None,
            candidates: None,
            arguments: None,
            member: Some("y".into()),
        };
        let x = Entity::new(a.key.member("x"), "method", &["TNamed"]);
        let version = |model: &Model| written(model).split('"').nth(7).map(str::to_owned).unwrap();
        assert_eq!(version(&model(vec![a.clone()], vec![])), "1.0.0");
        assert_eq!(
            version(&model(vec![a.clone(), x.clone()], vec![member.clone()])),
            "1.1.0"
        );
        assert_eq!(version(&model(vec![a.clone(), directory.clone()], vec![])), "1.4.0");
        assert_eq!(version(&model(vec![a, x, directory], vec![member])), "1.4.0");
    }

    #[test]
    fn refuses_a_duplicate_key_and_a_dangling_reference() {
        let duplicate = write(&model(vec![file("a.rb"), file("a.rb")], vec![]), &mut Vec::new());
        assert!(matches!(duplicate, Err(WriteError::DuplicateKey(key)) if key == "rb:a.rb"));

        let mut orphan = Entity::new(Key::module("a.rb").member("A"), "class", &["TNamed"]);
        orphan.parent = Some(Key::module("missing.rb"));
        let dangling = write(&model(vec![file("a.rb"), orphan], vec![]), &mut Vec::new());
        assert!(matches!(dangling, Err(WriteError::Dangling { to, .. }) if to == "rb:missing.rb"));
    }

    #[test]
    fn the_header_and_every_message_name_the_models_own_language() {
        let mut python = model(vec![file("a.py")], vec![]);
        python.lang = "python";
        python.extractor = vec![("name", "codegraph-python".into()), ("ruff", "0.0.0".into())];
        let text = written(&python);
        let header = text.lines().next().expect("a header");
        assert!(
            header.contains(r#""lang":"python","extractor":{"name":"codegraph-python","ruff":"0.0.0"}"#),
            "{header}"
        );
        python.entities.push(file("a.py"));
        let duplicate = write(&python, &mut Vec::new());
        assert!(matches!(duplicate, Err(WriteError::DuplicateKey(key)) if key == "python:a.py"));
    }
}
