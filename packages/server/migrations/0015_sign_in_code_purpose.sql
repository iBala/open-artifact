-- What an emailed code may be spent on. Existing codes are sign-in codes.
-- A reader's code for a verified link is 'reader:<artifact id>' and is never
-- accepted to sign in, by the web or the command line.
ALTER TABLE `sign_in_codes` ADD `purpose` text DEFAULT 'sign_in' NOT NULL;