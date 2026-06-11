#include "cute_face_player.h"

#include <esp_log.h>

#define TAG "CuteFacePlayer"

CuteFacePlayer::CuteFacePlayer(lv_obj_t* parent, int width, int height)
    : width_(width), height_(height) {

    if (width_ != 128 || height_ != 64) {
        ESP_LOGW(TAG, "Unsupported display size: %dx%d (only 128x64 supported)", width_, height_);
        return;
    }

    size_t buf_size = LV_DRAW_BUF_SIZE(width_, height_, LV_COLOR_FORMAT_I1);

    uint8_t* buf = (uint8_t*)malloc(buf_size);
    if (!buf) {
        ESP_LOGE(TAG, "Failed to allocate canvas buffer (%zu bytes)", buf_size);
        return;
    }

    canvas_ = lv_canvas_create(parent);
    lv_canvas_set_buffer(canvas_, buf, width_, height_, LV_COLOR_FORMAT_I1);
    lv_obj_set_size(canvas_, width_, height_);
    lv_obj_set_pos(canvas_, 0, 0);
    lv_obj_add_flag(canvas_, LV_OBJ_FLAG_HIDDEN);

    lv_canvas_set_palette(canvas_, 0, lv_color32_t{0x00, 0x00, 0x00, 0xFF});
    lv_canvas_set_palette(canvas_, 1, lv_color32_t{0xFF, 0xFF, 0xFF, 0xFF});

    lv_canvas_fill_bg(canvas_, lv_color_black(), LV_OPA_COVER);

    timer_ = lv_timer_create(TimerCallback, 300, this);
    lv_timer_pause(timer_);

    ESP_LOGI(TAG, "Initialized for %dx%d (buf=%zu bytes)", width_, height_, buf_size);
}

CuteFacePlayer::~CuteFacePlayer() {
    if (timer_) {
        lv_timer_delete(timer_);
    }
    if (canvas_) {
        lv_draw_buf_t* draw_buf = lv_canvas_get_draw_buf(canvas_);
        if (draw_buf && draw_buf->data) {
            free((void*)draw_buf->data);
            draw_buf->data = nullptr;
        }
        lv_obj_del(canvas_);
    }
}

bool CuteFacePlayer::Play(const char* emotion) {
    if (!canvas_ || width_ != 128 || height_ != 64) {
        return false;
    }

    const CuteFaceInfo* anim = FindCuteFace(emotion);
    if (!anim) {
        ESP_LOGW(TAG, "No cute face for emotion: %s", emotion);
        return false;
    }

    Stop();

    current_anim_ = anim;
    current_frame_ = 0;
    is_playing_ = true;

    lv_obj_remove_flag(canvas_, LV_OBJ_FLAG_HIDDEN);
    ShowNextFrame();

    lv_timer_resume(timer_);

    ESP_LOGI(TAG, "Playing face: %s (%d frames)", emotion, anim->frame_count);
    return true;
}

void CuteFacePlayer::Stop() {
    if (!is_playing_) return;

    is_playing_ = false;
    current_anim_ = nullptr;
    current_frame_ = 0;

    lv_timer_pause(timer_);
    lv_obj_add_flag(canvas_, LV_OBJ_FLAG_HIDDEN);
}

void CuteFacePlayer::TimerCallback(lv_timer_t* timer) {
    auto* self = static_cast<CuteFacePlayer*>(lv_timer_get_user_data(timer));
    self->ShowNextFrame();
}

void CuteFacePlayer::ShowNextFrame() {
    if (!is_playing_ || !current_anim_ || !canvas_) return;

    lv_draw_buf_t* draw_buf = lv_canvas_get_draw_buf(canvas_);
    if (!draw_buf || !draw_buf->data) return;

    const int bytes = current_anim_->bytes_per_frame;
    const uint8_t* frame_data = (const uint8_t*)current_anim_->frames + (current_frame_ * bytes);

    size_t palette_bytes = LV_COLOR_INDEXED_PALETTE_SIZE(LV_COLOR_FORMAT_I1) * sizeof(lv_color32_t);
    memcpy((uint8_t*)draw_buf->data + palette_bytes, frame_data, bytes);
    lv_obj_invalidate(canvas_);

    uint32_t delay = current_anim_->delays[current_frame_];
    if (delay < 100) delay = 100;
    lv_timer_set_period(timer_, delay);

    current_frame_++;
    if (current_frame_ >= current_anim_->frame_count) {
        current_frame_ = 0;
    }
}
