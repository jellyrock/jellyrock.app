// The site's content collections. News posts are Markdown files in src/content/news/ (README: News).
import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const news = defineCollection({
  loader: glob({
    pattern: '*.md',
    base: './src/content/news',
    // The file name is the post's address: v3.6.0.md is /news/v3.6.0/. The default id would drop the dots.
    generateId: ({ entry }) => {
      const id = entry.replace(/\.md$/, '');
      if (!/^[a-z0-9]+([.-][a-z0-9]+)*$/.test(id)) {
        throw new Error(
          `src/content/news/${entry}: name the file in lowercase letters, digits, dots and hyphens, as in v3.6.0.md`
        );
      }
      return id;
    },
  }),
  schema: ({ image }) =>
    z.object({
      title: z.string(),
      /** One or two sentences: the line under the title on /news/, and the page's description. */
      description: z.string(),
      /** The day the post is published, as YYYY-MM-DD. */
      date: z.coerce.date(),
      /** The picture link previews show and /news/ lists: a screenshot (`~/assets/images/...`) or a path relative to the post. */
      image: image().optional(),
    }),
});

export const collections = { news };
