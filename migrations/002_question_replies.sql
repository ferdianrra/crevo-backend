--
--  002_question_replies.sql
--  DesignApp
--
--  Created by Ferdiansyah Annora on 22/04/26.
--

-- Questions are immutable after publishing. Their numbers match the 1-based PostgreSQL array.
CREATE TABLE replies (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    post_id uuid NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    question_number smallint NOT NULL CHECK (question_number BETWEEN 1 AND 10),
    author_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    request_id uuid NOT NULL,
    body text NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 2000),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (author_id, request_id)
);

CREATE INDEX replies_thread ON replies (post_id, question_number, created_at DESC, id DESC);
