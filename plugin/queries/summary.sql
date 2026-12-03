-- page: how-to/query-model-db.md
-- what: the model in one row — its language and how much it holds, directories counted apart from files
-- parameters: none

SELECT (SELECT value FROM meta WHERE key = 'lang')                  AS lang,
       (SELECT count(*) FROM entity)                                AS entities,
       (SELECT count(*) FROM entity WHERE is_stub = 1)              AS stubs,
       (SELECT count(*) FROM edge)                                  AS edges,
       -- a row of the file table that ends with '/' is a directory
       (SELECT count(*) FROM file WHERE substr(path, -1) <> '/')    AS files,
       (SELECT count(*) FROM file WHERE substr(path, -1) = '/')     AS directories;
