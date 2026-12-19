CREATE TABLE assets (
 id varchar(64) PRIMARY KEY CHECK(id ~ '^[0-9a-f]{64}$'),
 storage_key varchar(255) NOT NULL UNIQUE,
 mime_type varchar(32) NOT NULL CHECK(mime_type='image/webp'),
 byte_size bigint NOT NULL CHECK(byte_size>0), width integer NOT NULL CHECK(width>0), height integer NOT NULL CHECK(height>0),
 created_at timestamptz(3) NOT NULL DEFAULT now()
);
CREATE TABLE novels (
 id varchar(64) PRIMARY KEY CHECK(id ~ '^[0-9a-f]{64}$'),
 source_url varchar(2048) NOT NULL UNIQUE, slug varchar(255) NOT NULL UNIQUE,
 source_post_id bigint, title varchar(512) NOT NULL CHECK(length(btrim(title))>0),
 alternative_titles varchar(512)[] NOT NULL DEFAULT '{}',
 description_text text, description_html text, author_name varchar(512), country_name varchar(100),
 novel_type varchar(32), source_status varchar(64), content_language varchar(63), source_language varchar(63),
 publication_raw varchar(255), publication_year smallint CHECK(publication_year BETWEEN 1 AND 9999),
 declared_chapter_count_raw varchar(100), declared_chapter_count integer CHECK(declared_chapter_count>=0),
 rating_value numeric(6,3) CHECK(rating_value>=0 AND rating_value<1000),
 rating_min numeric(6,3) CHECK(rating_min>=0 AND rating_min<1000), rating_max numeric(6,3) CHECK(rating_max>=0 AND rating_max<1000),
 rating_count bigint CHECK(rating_count>=0), bookmark_count bigint CHECK(bookmark_count>=0),
 cover_source_url varchar(2048), cover_asset_id varchar(64) REFERENCES assets(id) ON DELETE RESTRICT,
 source_published_at timestamptz(3), source_updated_at timestamptz(3),
 order_status varchar(16) NOT NULL DEFAULT 'needs_review' CHECK(order_status IN('needs_review','verified')),
 inventory_complete boolean NOT NULL DEFAULT false,
 extra_metadata jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(extra_metadata)='object'),
 first_seen_at timestamptz(3) NOT NULL DEFAULT now(), last_seen_at timestamptz(3) NOT NULL DEFAULT now(),
 metadata_scraped_at timestamptz(3) NOT NULL DEFAULT now(), created_at timestamptz(3) NOT NULL DEFAULT now(), updated_at timestamptz(3) NOT NULL DEFAULT now(),
 CHECK(rating_min IS NULL OR rating_max IS NULL OR rating_min<rating_max),
 CHECK(rating_value IS NULL OR rating_min IS NULL OR rating_value>=rating_min),
 CHECK(rating_value IS NULL OR rating_max IS NULL OR rating_value<=rating_max)
);
CREATE TABLE chapters (
 id varchar(64) PRIMARY KEY CHECK(id ~ '^[0-9a-f]{64}$'), novel_id varchar(64) NOT NULL REFERENCES novels(id) ON DELETE CASCADE,
 source_url varchar(2048) NOT NULL UNIQUE, raw_label varchar(1024) NOT NULL CHECK(length(btrim(raw_label))>0), title varchar(512),
 raw_index integer NOT NULL CHECK(raw_index>=0), number_candidates varchar(64)[] NOT NULL DEFAULT '{}',
 kind varchar(16) NOT NULL CHECK(kind IN('prologue','main','extra','side_story','unknown')),
 sequence_index integer CHECK(sequence_index>=0),
 listed_published_date date, listed_published_raw varchar(100),
 source_published_at timestamptz(3), source_updated_at timestamptz(3), uploader_name varchar(255),
 source_prev_url varchar(2048), source_next_url varchar(2048),
 content_html text, content_text text, content_hash varchar(64) CHECK(content_hash ~ '^[0-9a-f]{64}$'),
 content_status varchar(16) NOT NULL DEFAULT 'pending' CHECK(content_status IN('pending','complete')),
 content_scraped_at timestamptz(3), last_attempt_at timestamptz(3), last_error varchar(1024),
 last_seen_at timestamptz(3) NOT NULL DEFAULT now(), created_at timestamptz(3) NOT NULL DEFAULT now(), updated_at timestamptz(3) NOT NULL DEFAULT now(),
 CONSTRAINT chapters_sequence UNIQUE(novel_id,sequence_index) DEFERRABLE INITIALLY DEFERRED,
 CHECK((content_status='complete' AND length(btrim(content_html))>0 AND content_html IS NOT NULL AND length(btrim(content_text))>0 AND content_text IS NOT NULL AND content_hash IS NOT NULL AND content_scraped_at IS NOT NULL)
 OR (content_status='pending' AND content_html IS NULL AND content_text IS NULL AND content_hash IS NULL AND content_scraped_at IS NULL))
);
CREATE TABLE genres(slug varchar(255) PRIMARY KEY,name varchar(255) NOT NULL CHECK(length(btrim(name))>0),source_url varchar(2048) NOT NULL UNIQUE,created_at timestamptz(3) NOT NULL DEFAULT now(),updated_at timestamptz(3) NOT NULL DEFAULT now());
CREATE TABLE tags(LIKE genres INCLUDING ALL);
CREATE TABLE novel_genres(novel_id varchar(64) NOT NULL REFERENCES novels(id) ON DELETE CASCADE,genre_slug varchar(255) NOT NULL REFERENCES genres(slug),PRIMARY KEY(novel_id,genre_slug));
CREATE TABLE novel_tags(novel_id varchar(64) NOT NULL REFERENCES novels(id) ON DELETE CASCADE,tag_slug varchar(255) NOT NULL REFERENCES tags(slug),PRIMARY KEY(novel_id,tag_slug));
CREATE TABLE chapter_assets(chapter_id varchar(64) NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,position integer NOT NULL CHECK(position>=0),asset_id varchar(64) NOT NULL REFERENCES assets(id),source_url varchar(2048) NOT NULL,alt_text varchar(1024),PRIMARY KEY(chapter_id,position));
CREATE INDEX novels_title_idx ON novels(title);
CREATE INDEX novels_status_idx ON novels(source_status);
CREATE INDEX novels_cover_idx ON novels(cover_asset_id);
CREATE INDEX chapters_resume_idx ON chapters(novel_id,content_status);
CREATE INDEX novel_genres_genre_idx ON novel_genres(genre_slug);
CREATE INDEX novel_tags_tag_idx ON novel_tags(tag_slug);
CREATE INDEX chapter_assets_asset_idx ON chapter_assets(asset_id);
