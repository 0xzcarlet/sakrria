CREATE TABLE asset_publications (
 asset_id varchar(64) PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
 provider varchar(16) NOT NULL CHECK(provider='r2'),
 bucket varchar(63) NOT NULL CHECK(length(bucket)>=3),
 object_key varchar(1024) NOT NULL CHECK(length(object_key)>0),
 public_url varchar(2048) NOT NULL CHECK(public_url LIKE 'https://%'),
 uploaded_at timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);
CREATE VIEW catalog_novel_covers AS
 SELECT n.id AS novel_id,a.id AS asset_id,a.storage_key,a.mime_type,a.byte_size,a.width,a.height,
        p.provider,p.bucket,p.object_key,p.public_url AS cover_url,p.uploaded_at
 FROM novels n LEFT JOIN assets a ON a.id=n.cover_asset_id
 LEFT JOIN asset_publications p ON p.asset_id=a.id;
