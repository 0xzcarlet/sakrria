-- Preserve existing SakuraNovel IDs/content while isolating future site catalogs.
CREATE TABLE sources (
 id varchar(63) PRIMARY KEY CHECK(id ~ '^[a-z][a-z0-9_-]{0,62}$'),
 name varchar(100) NOT NULL CHECK(length(btrim(name))>0),
 base_url varchar(2048) NOT NULL UNIQUE,
 created_at timestamptz(3) NOT NULL DEFAULT now(),
 updated_at timestamptz(3) NOT NULL DEFAULT now()
);
INSERT INTO sources(id,name,base_url) VALUES('sakuranovel','SakuraNovel','https://sakuranovel.id/');
ALTER TABLE novels ADD COLUMN source_id varchar(63) REFERENCES sources(id);
UPDATE novels SET source_id='sakuranovel' WHERE source_url LIKE 'https://sakuranovel.id/%';
ALTER TABLE novels ALTER COLUMN source_id SET NOT NULL;
ALTER TABLE novels DROP CONSTRAINT novels_slug_key;
ALTER TABLE novels ADD CONSTRAINT novels_source_slug_key UNIQUE(source_id,slug);
ALTER TABLE novels ADD CONSTRAINT novels_id_source_key UNIQUE(id,source_id);
ALTER TABLE genres ADD COLUMN source_id varchar(63) REFERENCES sources(id);
ALTER TABLE tags ADD COLUMN source_id varchar(63) REFERENCES sources(id);
UPDATE genres SET source_id='sakuranovel' WHERE source_url LIKE 'https://sakuranovel.id/%';
UPDATE tags SET source_id='sakuranovel' WHERE source_url LIKE 'https://sakuranovel.id/%';
ALTER TABLE genres ALTER COLUMN source_id SET NOT NULL;
ALTER TABLE tags ALTER COLUMN source_id SET NOT NULL;
ALTER TABLE novel_genres ADD COLUMN source_id varchar(63);
ALTER TABLE novel_tags ADD COLUMN source_id varchar(63);
UPDATE novel_genres r SET source_id=n.source_id FROM novels n WHERE n.id=r.novel_id;
UPDATE novel_tags r SET source_id=n.source_id FROM novels n WHERE n.id=r.novel_id;
ALTER TABLE novel_genres ALTER COLUMN source_id SET NOT NULL;
ALTER TABLE novel_tags ALTER COLUMN source_id SET NOT NULL;
ALTER TABLE novel_genres DROP CONSTRAINT novel_genres_genre_slug_fkey;
ALTER TABLE novel_tags DROP CONSTRAINT novel_tags_tag_slug_fkey;
ALTER TABLE genres DROP CONSTRAINT genres_pkey;
ALTER TABLE tags DROP CONSTRAINT tags_pkey;
ALTER TABLE genres ADD PRIMARY KEY(source_id,slug);
ALTER TABLE tags ADD PRIMARY KEY(source_id,slug);
ALTER TABLE novel_genres DROP CONSTRAINT novel_genres_novel_id_fkey;
ALTER TABLE novel_tags DROP CONSTRAINT novel_tags_novel_id_fkey;
ALTER TABLE novel_genres ADD FOREIGN KEY(novel_id,source_id) REFERENCES novels(id,source_id) ON DELETE CASCADE;
ALTER TABLE novel_tags ADD FOREIGN KEY(novel_id,source_id) REFERENCES novels(id,source_id) ON DELETE CASCADE;
ALTER TABLE novel_genres ADD FOREIGN KEY(source_id,genre_slug) REFERENCES genres(source_id,slug);
ALTER TABLE novel_tags ADD FOREIGN KEY(source_id,tag_slug) REFERENCES tags(source_id,slug);
DROP INDEX novel_genres_genre_idx;
DROP INDEX novel_tags_tag_idx;
CREATE INDEX novel_genres_source_genre_idx ON novel_genres(source_id,genre_slug);
CREATE INDEX novel_tags_source_tag_idx ON novel_tags(source_id,tag_slug);
