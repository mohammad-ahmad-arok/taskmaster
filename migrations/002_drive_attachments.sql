ALTER TABLE task_notes MODIFY COLUMN attachment_type ENUM('file','drive','link') NULL;
UPDATE task_notes SET attachment_type = 'drive' WHERE attachment_type = 'file';
ALTER TABLE task_notes MODIFY COLUMN attachment_type ENUM('drive','link') NULL;
