/**
 * Todos API routes
 */

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { v4 as uuidv4 } from 'uuid';

import { authenticate, optionalAuth } from '../middleware/auth.js';
import { asyncHandler, Errors } from '../middleware/errorHandler.js';
import { supabaseAdmin } from '../lib/supabase.js';

import type { ErrorResponse } from '../types/api.js';

const router = Router();

// 'none' = no priority (the Android client sends it; allowed by migration 016).
const PRIORITY_VALUES = ['none', 'low', 'medium', 'high'] as const;
type Priority = (typeof PRIORITY_VALUES)[number];

// Due dates arrive as full ISO datetimes or plain YYYY-MM-DD (date pickers); stored as timestamptz.
const dueDateSchema = z
  .string()
  .refine((v) => /^\d{4}-\d{2}-\d{2}(T.*)?$/.test(v) && !Number.isNaN(new Date(v).getTime()), 'Invalid date');

function normalizeDue(v: string | null | undefined): string | null {
  return v ? new Date(v).toISOString() : null;
}

/**
 * Clients (Android) name the free-text field `notes`; the column is `description`.
 * Emit both so either client works.
 */
function present<T extends { description: string | null }>(todo: T): T & { notes: string | null } {
  return { ...todo, notes: todo.description };
}

// ============================================================================
// Types
// ============================================================================

interface Todo {
  id: string;
  user_id: string;
  recording_id: string | null;
  title: string;
  description: string | null;
  is_completed: boolean;
  priority: Priority;
  due_date: string | null;
  assignee: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface CreateTodoRequest {
  title: string;
  description?: string;
  notes?: string;
  priority?: Priority;
  due_date?: string;
  assignee?: string;
  recording_id?: string;
}

interface UpdateTodoRequest {
  title?: string;
  description?: string | null;
  notes?: string | null;
  is_completed?: boolean;
  priority?: Priority;
  due_date?: string | null;
  assignee?: string | null;
}

interface ListTodosResponse {
  todos: Todo[];
  meta: {
    page: number;
    per_page: number;
    total_count: number;
    total_pages: number;
  };
}

interface CreateTodosFromTextRequest {
  text: string;
  recording_id?: string;
}

// ============================================================================
// Validation Schemas
// ============================================================================

const createTodoSchema = z.object({
  title: z.string().min(1).max(500),
  description: z.string().max(2000).optional(),
  notes: z.string().max(2000).optional(),
  priority: z.enum(PRIORITY_VALUES).optional().default('medium'),
  due_date: dueDateSchema.optional(),
  assignee: z.string().max(200).optional(),
  recording_id: z.string().uuid().optional(),
});

const updateTodoSchema = z.object({
  title: z.string().min(1).max(500).optional(),
  description: z.string().max(2000).optional().nullable(),
  notes: z.string().max(2000).optional().nullable(),
  is_completed: z.boolean().optional(),
  priority: z.enum(PRIORITY_VALUES).optional(),
  due_date: dueDateSchema.optional().nullable(),
  assignee: z.string().max(200).optional().nullable(),
});

const listQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional().default(1),
  per_page: z.coerce.number().int().positive().max(100).optional().default(50),
  completed: z.enum(['true', 'false', 'all']).optional(),
  // The Android app (Retrofit `@Query("is_completed") Boolean?`) sends is_completed=true|false.
  // Before this alias was read it was ignored, so both of the app's tabs got every to-do.
  // A value other than true/false/all is ignored (no filter), as the whole parameter was before.
  is_completed: z.enum(['true', 'false', 'all']).optional().catch(undefined),
  sort: z.enum(['created_at', 'updated_at', 'due_date', 'priority']).optional().default('created_at'),
  order: z.enum(['asc', 'desc']).optional().default('desc'),
});

const createFromTextSchema = z.object({
  text: z.string().min(1).max(10000),
  recording_id: z.string().uuid().optional(),
});

// ============================================================================
// Routes
// ============================================================================

/**
 * GET /api/todos
 * List all todos for the authenticated user
 * Allows guest access (returns empty list for unauthenticated users)
 */
router.get(
  '/',
  optionalAuth,
  asyncHandler(async (req: Request, res: Response<ListTodosResponse | ErrorResponse>) => {
    // Return empty list for guest users (not authenticated)
    if (!req.user) {
      res.json({
        todos: [],
        meta: {
          page: 1,
          per_page: 50,
          total_count: 0,
          total_pages: 0,
        },
      });
      return;
    }

    const userId = req.user.id;
    const query = listQuerySchema.parse(req.query);

    // Filter by completion status. `completed` wins when both are sent. The web app sends neither
    // (its `status` parameter is not read here; it filters on its own side), so it still gets every to-do.
    const completed = query.completed ?? query.is_completed ?? 'all';
    // The same filters for the page and, when the page is past the end, for the count.
    const filtered = <C extends string>(columns: C, options: { count: 'exact'; head?: boolean }) => {
      let q = supabaseAdmin.from('todos').select(columns, options).eq('user_id', userId);
      if (completed === 'true') {
        q = q.eq('is_completed', true);
      } else if (completed === 'false') {
        q = q.eq('is_completed', false);
      }
      return q;
    };

    // Sorting and pagination
    const offset = (query.page - 1) * query.per_page;
    let { data: todos, error, count } = await filtered('*', { count: 'exact' })
      .order(query.sort, { ascending: query.order === 'asc' })
      .range(offset, offset + query.per_page - 1);

    // PGRST103: the page is past the last row. That is an empty page, not a 500.
    if (error?.code === 'PGRST103') {
      const counted = await filtered('id', { count: 'exact', head: true });
      todos = [];
      count = counted.count;
      error = counted.error;
    }

    if (error) {
      console.error('Failed to list todos:', error);
      throw Errors.internal('Failed to list todos', 'TODO_LIST_FAILED');
    }

    const totalCount = count || 0;
    const totalPages = Math.ceil(totalCount / query.per_page);

    res.json({
      todos: (todos || []).map(present),
      meta: {
        page: query.page,
        per_page: query.per_page,
        total_count: totalCount,
        total_pages: totalPages,
      },
    });
  })
);

/**
 * POST /api/todos
 * Create a new todo
 */
router.post(
  '/',
  authenticate,
  asyncHandler(async (req: Request, res: Response<{ todo: Todo } | ErrorResponse>) => {
    const userId = req.user!.id;
    const body = createTodoSchema.parse(req.body) as CreateTodoRequest;

    const { data: todo, error } = await supabaseAdmin
      .from('todos')
      .insert({
        id: uuidv4(),
        user_id: userId,
        title: body.title,
        description: body.description || body.notes || null,
        priority: body.priority || 'medium',
        due_date: normalizeDue(body.due_date),
        ...(body.assignee?.trim() ? { assignee: body.assignee.trim() } : {}),
        recording_id: body.recording_id || null,
        is_completed: false,
      })
      .select()
      .single();

    if (error || !todo) {
      console.error('Failed to create todo:', error);
      throw Errors.internal('Failed to create todo', 'TODO_CREATE_FAILED');
    }

    res.status(201).json({ todo: present(todo) });
  })
);

/**
 * POST /api/todos/from-text
 * Parse text (from voice transcription) and create todos
 */
router.post(
  '/from-text',
  authenticate,
  asyncHandler(async (req: Request, res: Response<{ todos: Todo[] } | ErrorResponse>) => {
    const userId = req.user!.id;
    const body = createFromTextSchema.parse(req.body) as CreateTodosFromTextRequest;

    // Parse the text to extract todo items
    // Simple parsing: split by newlines, bullet points, or numbered lists
    const lines = body.text
      .split(/[\n\r]+/)
      .map(line => line.trim())
      .filter(line => line.length > 0)
      .map(line => {
        // Remove common list prefixes
        return line
          .replace(/^[-•*]\s*/, '')
          .replace(/^\d+[.)]\s*/, '')
          .replace(/^(todo|task|item):\s*/i, '')
          .trim();
      })
      .filter(line => line.length > 0 && line.length <= 500);

    if (lines.length === 0) {
      // If no clear list items, treat the whole text as one todo
      const title = body.text.substring(0, 500).trim();
      if (title.length > 0) {
        lines.push(title);
      }
    }

    // Create todos
    const todosToInsert = lines.map(title => ({
      id: uuidv4(),
      user_id: userId,
      title,
      description: null,
      priority: 'medium' as const,
      due_date: null,
      recording_id: body.recording_id || null,
      is_completed: false,
    }));

    if (todosToInsert.length === 0) {
      res.json({ todos: [] });
      return;
    }

    const { data: todos, error } = await supabaseAdmin
      .from('todos')
      .insert(todosToInsert)
      .select();

    if (error || !todos) {
      console.error('Failed to create todos from text:', error);
      throw Errors.internal('Failed to create todos', 'TODO_CREATE_FAILED');
    }

    res.status(201).json({ todos: todos.map(present) });
  })
);

/**
 * GET /api/todos/:id
 * Get a single todo
 */
router.get(
  '/:id',
  authenticate,
  asyncHandler(async (req: Request, res: Response<{ todo: Todo } | ErrorResponse>) => {
    const userId = req.user!.id;
    const todoId = req.params.id;

    const { data: todo, error } = await supabaseAdmin
      .from('todos')
      .select('*')
      .eq('id', todoId)
      .eq('user_id', userId)
      .single();

    if (error || !todo) {
      throw Errors.notFound('Todo not found', 'TODO_NOT_FOUND');
    }

    res.json({ todo: present(todo) });
  })
);

/**
 * PATCH /api/todos/:id
 * Update a todo
 */
router.patch(
  '/:id',
  authenticate,
  asyncHandler(async (req: Request, res: Response<{ todo: Todo } | ErrorResponse>) => {
    const userId = req.user!.id;
    const todoId = req.params.id;
    const body = updateTodoSchema.parse(req.body) as UpdateTodoRequest;

    // Build update object
    const updates: Record<string, unknown> = {};
    if (body.title !== undefined) updates.title = body.title;
    const newNotes = body.description !== undefined ? body.description : body.notes;
    if (newNotes !== undefined) updates.description = newNotes;
    if (body.priority !== undefined) updates.priority = body.priority;
    if (body.due_date !== undefined) updates.due_date = normalizeDue(body.due_date);
    if (body.assignee !== undefined) updates.assignee = body.assignee?.trim() || null;
    if (body.is_completed !== undefined) {
      updates.is_completed = body.is_completed;
      updates.completed_at = body.is_completed ? new Date().toISOString() : null;
    }

    if (Object.keys(updates).length === 0) {
      throw Errors.badRequest('No updates provided', undefined, 'TODO_NO_UPDATES');
    }

    const { data: todo, error } = await supabaseAdmin
      .from('todos')
      .update(updates)
      .eq('id', todoId)
      .eq('user_id', userId)
      .select()
      .single();

    if (error || !todo) {
      throw Errors.notFound('Todo not found', 'TODO_NOT_FOUND');
    }

    res.json({ todo: present(todo) });
  })
);

/**
 * DELETE /api/todos/:id
 * Delete a todo
 */
router.delete(
  '/:id',
  authenticate,
  asyncHandler(async (req: Request, res: Response<void | ErrorResponse>) => {
    const userId = req.user!.id;
    const todoId = req.params.id;

    const { error } = await supabaseAdmin
      .from('todos')
      .delete()
      .eq('id', todoId)
      .eq('user_id', userId);

    if (error) {
      console.error('Failed to delete todo:', error);
      throw Errors.internal('Failed to delete todo', 'TODO_DELETE_FAILED');
    }

    res.status(204).send();
  })
);

/**
 * POST /api/todos/:id/toggle
 * Toggle todo completion status
 */
router.post(
  '/:id/toggle',
  authenticate,
  asyncHandler(async (req: Request, res: Response<{ todo: Todo } | ErrorResponse>) => {
    const userId = req.user!.id;
    const todoId = req.params.id;

    // Get current status
    const { data: existing, error: fetchError } = await supabaseAdmin
      .from('todos')
      .select('is_completed')
      .eq('id', todoId)
      .eq('user_id', userId)
      .single();

    if (fetchError || !existing) {
      throw Errors.notFound('Todo not found', 'TODO_NOT_FOUND');
    }

    const newStatus = !existing.is_completed;

    const { data: todo, error } = await supabaseAdmin
      .from('todos')
      .update({
        is_completed: newStatus,
        completed_at: newStatus ? new Date().toISOString() : null,
      })
      .eq('id', todoId)
      .eq('user_id', userId)
      .select()
      .single();

    if (error || !todo) {
      throw Errors.internal('Failed to toggle todo', 'TODO_TOGGLE_FAILED');
    }

    res.json({ todo: present(todo) });
  })
);

export default router;
